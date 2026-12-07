// The browser's interview loop, driven by the realtime events a real call
// produces, with the voice line and the API faked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Interview } from '../web/client.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function rig({ answerDelay = 0, decisions = [] } = {}) {
  const log = [];
  const api = {
    answered: [],
    spoken: [],
    async answer(_id, text) {
      this.answered.push(text);
      await wait(answerDelay);
      return decisions.shift() || { action: 'ask', line: 'And then?', stage: 'How', point_at: '', seq: 1 };
    },
    async command(_id, cmd) { log.push(`command:${cmd}`); return decisions.shift(); },
    async spoke(_id, text) { this.spoken.push(text); },
    async finish() { log.push('finish'); return { status: 'done' }; },
  };
  const ui = {
    lines: [], states: [], points: [], errors: [],
    line(who, text, partial) { if (!partial) this.lines.push(`${who}: ${text}`); },
    state(s) { this.states.push(s); }, point(p) { this.points.push(p); }, stage() {}, error(m) { this.errors.push(m); },
    done() { log.push('done'); },
  };
  const iv = new Interview(api, { id: 'abcdefghijkl' }, ui);
  const voice = {
    said: [], fillers: 0,
    say(line, kind) { this.said.push([kind, line]); }, filler() { this.fillers += 1; }, hangup() { log.push('hangup'); }, mute() {},
  };
  iv.mode = 'voice';
  iv.voice = voice;
  const event = (type, extra = {}, kind) => iv.onVoiceEvent({ type, ...extra }, kind);
  return { iv, api, ui, voice, log, event };
}

test('an answer goes to Claude, and the voice says the line it chose', async () => {
  const { api, voice, event } = rig();
  event('input_audio_buffer.speech_started');
  event('input_audio_buffer.speech_stopped');
  event('conversation.item.input_audio_transcription.completed', { transcript: 'It adds a retry flag.' });
  await wait(10);
  assert.deepEqual(api.answered, ['It adds a retry flag.']);
  assert.deepEqual(voice.said, [['line', 'And then?']]);
  assert.equal(voice.fillers, 0);                          // Claude was quick: no filler
});

test('a slow decision gets a brief filler, and the filler is not recorded', async () => {
  const { api, voice, event } = rig({ answerDelay: 1400 });
  event('conversation.item.input_audio_transcription.completed', { transcript: 'Hmm, it merges options.' });
  await wait(1300);
  assert.equal(voice.fillers, 1);
  event('response.output_audio_transcript.done', { transcript: 'OK.' }, 'filler');
  await wait(200);
  assert.deepEqual(voice.said, [['line', 'And then?']]);
  event('response.output_audio_transcript.done', { transcript: 'OK, and then?' }, 'line');
  assert.deepEqual(api.spoken, ['OK, and then?']);         // only the real line is kept
});

test('a decision that arrives while you are talking waits until you stop', async () => {
  const { voice, event } = rig({ answerDelay: 50 });
  event('conversation.item.input_audio_transcription.completed', { transcript: 'First thought.' });
  event('input_audio_buffer.speech_started');              // they keep going
  await wait(100);
  assert.deepEqual(voice.said, []);                         // not spoken over them
  event('input_audio_buffer.speech_stopped');
  event('conversation.item.input_audio_transcription.completed', { transcript: '' });   // it was a cough
  assert.deepEqual(voice.said, [['line', 'And then?']]);
});

test('a newer answer makes the held decision moot', async () => {
  const { api, voice, event } = rig({ answerDelay: 50, decisions: [{ stale: true }, { action: 'ask', line: 'Which file?', stage: 'How', point_at: 'src/merge.ts' }] });
  event('conversation.item.input_audio_transcription.completed', { transcript: 'One.' });
  event('conversation.item.input_audio_transcription.completed', { transcript: 'One, and two.' });
  await wait(150);
  assert.deepEqual(api.answered, ['One.', 'One, and two.']);
  assert.deepEqual(voice.said, [['line', 'Which file?']]);
});

test('pointing at a file reaches the screen', async () => {
  const { ui, event } = rig({ decisions: [{ action: 'ask', line: "What's going on in merge.ts?", stage: 'Adversarial', point_at: 'source/utils/merge.ts' }] });
  event('conversation.item.input_audio_transcription.completed', { transcript: 'Done.' });
  await wait(10);
  assert.deepEqual(ui.points, ['source/utils/merge.ts']);
});

test('the closing line is heard to the end, then it hangs up and grades', async () => {
  const { voice, log, event } = rig({ decisions: [{ action: 'close', line: "Thanks. I'm writing up my notes.", stage: 'Diligence', point_at: '' }] });
  event('conversation.item.input_audio_transcription.completed', { transcript: 'That is all I checked.' });
  await wait(10);
  assert.deepEqual(voice.said, [['close', "Thanks. I'm writing up my notes."]]);
  event('response.done', {}, 'close');
  await wait(50);
  assert.ok(!log.includes('finish'));                       // generated is not heard
  event('output_audio_buffer.stopped', {}, 'close');
  await wait(400);
  assert.deepEqual(log, ['hangup', 'finish', 'done']);
});

test('after the close, nothing more is sent to Claude', async () => {
  const { api, event } = rig({ decisions: [{ action: 'close', line: 'Thanks.', stage: 'Diligence', point_at: '' }] });
  event('conversation.item.input_audio_transcription.completed', { transcript: 'Done.' });
  await wait(10);
  event('conversation.item.input_audio_transcription.completed', { transcript: 'Oh, one more thing.' });
  await wait(10);
  assert.deepEqual(api.answered, ['Done.']);
});
