/**
 * criti's browser client: the API, the voice line, and the interview loop.
 *
 * No DOM here — the web page (app.js) and the Chrome extension's side panel both
 * import this file and draw their own UI from its callbacks.
 *
 * The loop, in voice:
 *   you stop talking → the provider transcribes it → POST answer → Claude picks
 *   the next line → the voice is asked to say exactly that (response.create).
 * The voice never replies on its own in an interview. If Claude takes more than
 * a beat, the voice says a brief neutral "OK" so the pause doesn't feel dead.
 */

export function createApi(base, token) {
  const root = String(base || './').replace(/\/?$/, '/');
  async function call(method, path, data) {
    const res = await fetch(`${root}api/${path}`, {
      method,
      credentials: 'include',
      headers: { 'x-criti-token': token, ...(data ? { 'Content-Type': 'application/json' } : {}) },
      body: data ? JSON.stringify(data) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(json.error || `criti answered ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return json;
  }
  return {
    health: () => call('GET', 'health'),
    status: () => call('GET', 'status'),
    sessions: () => call('GET', 'sessions'),
    create: (target) => call('POST', 'sessions', { target }),
    get: (id) => call('GET', `sessions/${id}`),
    scores: (id) => call('GET', `sessions/${id}/scores`),
    open: (id) => call('POST', `sessions/${id}/open`),
    answer: (id, text) => call('POST', `sessions/${id}/answer`, { text }),
    command: (id, cmd) => call('POST', `sessions/${id}/command`, { cmd }),
    spoke: (id, text) => call('POST', `sessions/${id}/spoke`, { text }),
    finish: (id) => call('POST', `sessions/${id}/finish`),
    voice: (id, mode, voice) => call('POST', `sessions/${id}/voice`, { mode, voice }),
    profile: () => call('GET', 'profile'),
    clearProfile: () => call('DELETE', 'profile'),
  };
}

/** One WebRTC call to the realtime voice. */
export class VoiceLine {
  constructor({ onEvent, onState }) {
    this.onEvent = onEvent;
    this.onState = onState || (() => {});
    this.kinds = new Map();      // response id → 'line' | 'filler' | 'close'
    this.pendingKind = [];       // kinds of responses requested, not yet created
  }

  async connect(minted, mic) {
    this.minted = minted;
    this.mic = mic;
    const pc = new RTCPeerConnection();
    this.pc = pc;
    this.audio = new Audio();
    this.audio.autoplay = true;
    this.audio.playsInline = true;
    pc.ontrack = (e) => { this.audio.srcObject = e.streams[0]; this.audio.play?.().catch(() => {}); };
    pc.onconnectionstatechange = () => {
      if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) this.onState('dropped');
    };
    for (const track of mic.getTracks()) pc.addTrack(track, mic);
    this.channel = pc.createDataChannel('oai-events');
    const opened = new Promise((resolve) => { this.channel.onopen = resolve; });
    this.channel.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === 'response.created') {
        const kind = msg.response?.metadata?.criti || this.pendingKind.shift() || 'reply';
        this.kinds.set(msg.response?.id, kind);
      }
      this.onEvent(msg, this.kinds.get(msg.response_id || msg.response?.id));
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const answer = await fetch(minted.callUrl, {
      method: 'POST',
      body: offer.sdp,
      headers: { Authorization: `Bearer ${minted.value}`, 'Content-Type': 'application/sdp' },
    });
    if (!answer.ok) throw new Error(`The voice service refused the call (${answer.status}).`);
    await pc.setRemoteDescription({ type: 'answer', sdp: await answer.text() });
    await opened;
  }

  send(event) {
    if (this.channel?.readyState === 'open') this.channel.send(JSON.stringify(event));
  }

  /** Ask the voice to say `line`. `kind` tags the response so its transcript can be told apart. */
  say(line, kind = 'line') {
    this.pendingKind.push(kind);
    this.send({
      type: 'response.create',
      response: {
        metadata: { criti: kind },
        instructions: `${this.minted.instructions}\n\nSay this now, as your next turn:\n"""${line}"""`,
      },
    });
  }

  /** A brief neutral acknowledgement, kept out of the conversation's memory. */
  filler() {
    this.pendingKind.push('filler');
    this.send({
      type: 'response.create',
      response: {
        conversation: 'none',
        metadata: { criti: 'filler' },
        instructions: `${this.minted.instructions}\n\nSay only a short neutral acknowledgement, two or three words, such as "OK." or "Mm, OK." Nothing else. Do not ask anything.`,
      },
    });
  }

  /** Let the voice run its own turns (the debrief). */
  begin() { this.send({ type: 'response.create' }); }

  cancel() { this.send({ type: 'response.cancel' }); }

  mute(muted) { for (const t of this.mic?.getAudioTracks() || []) t.enabled = !muted; }

  hangup() {
    try { this.channel?.close(); } catch { /* already closed */ }
    try { this.pc?.close(); } catch { /* already closed */ }
    for (const t of this.mic?.getTracks() || []) t.stop();
    if (this.audio) this.audio.srcObject = null;
    this.pc = null;
  }
}

/**
 * The interview loop. `ui` receives:
 *   line(who, text, partial)   a transcript line ('interviewer' | 'you')
 *   state(name)                'connecting' | 'listening' | 'thinking' | 'speaking' | 'waiting' | 'grading' | 'done'
 *   point(path)                a file the interviewer is pointing at
 *   stage(name)                the stage, for a progress strip
 *   done(session)              the graded session
 *   error(message)
 */
export class Interview {
  constructor(api, session, ui) {
    this.api = api;
    this.id = session.id;
    this.session = session;
    this.ui = ui;
    this.voice = null;
    this.busy = 0;              // answers in flight
    this.userSpeaking = false;
    this.held = null;           // a decision that arrived while the user was talking
    this.closing = false;
    this.fillerTimer = null;
  }

  async startText() {
    this.mode = 'text';
    const first = await this.api.open(this.id);
    this.show(first);
    this.ui.state('listening');
  }

  async startVoice(voiceName) {
    this.mode = 'voice';
    this.ui.state('connecting');
    const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const minted = await this.api.voice(this.id, 'interview', voiceName);
    this.voice = new VoiceLine({ onEvent: (m, kind) => this.onVoiceEvent(m, kind), onState: (s) => s === 'dropped' && this.dropped() });
    await this.voice.connect(minted, mic);
    this.deadline = setTimeout(() => this.stop('time'), minted.maxMinutes * 60_000);
    const first = await this.api.open(this.id);
    this.deliver(first);
  }

  show(decision) {
    this.ui.line('interviewer', decision.line, false);
    if (decision.stage) this.ui.stage(decision.stage);
    if (decision.point_at) this.ui.point(decision.point_at);
  }

  /** Hand a decision to the voice (or the page), unless the user is mid-sentence. */
  deliver(decision) {
    clearTimeout(this.fillerTimer);
    if (decision.stage) this.ui.stage(decision.stage);
    if (decision.point_at) this.ui.point(decision.point_at);
    if (decision.action === 'close') this.closing = true;
    if (this.mode === 'text') {
      this.ui.line('interviewer', decision.line, false);
      if (this.closing) this.finish();
      else this.ui.state(decision.action === 'wait' ? 'waiting' : 'listening');
      return;
    }
    if (this.userSpeaking) { this.held = decision; return; }
    this.voice.say(decision.line, this.closing ? 'close' : 'line');
  }

  async submit(text) {
    const said = String(text || '').trim();
    if (!said || this.closing) return;
    if (this.mode === 'text') this.ui.line('you', said, false);
    this.held = null;
    this.busy += 1;
    this.ui.state('thinking');
    if (this.mode === 'voice') {
      clearTimeout(this.fillerTimer);
      this.fillerTimer = setTimeout(() => this.voice?.filler(), 1200);
    }
    try {
      const decision = await this.api.answer(this.id, said);
      if (!decision.stale) this.deliver(decision);
    } catch (err) {
      this.ui.error(err.message);
      this.ui.state('listening');
    } finally {
      this.busy -= 1;
    }
  }

  async press(cmd) {
    if (this.closing) return;
    this.ui.state('thinking');
    try {
      const decision = await this.api.command(this.id, cmd);
      if (!decision.stale) this.deliver(decision);
    } catch (err) {
      this.ui.error(err.message);
    }
  }

  onVoiceEvent(msg, kind) {
    const type = msg.type;
    if (type === 'input_audio_buffer.speech_started') {
      this.userSpeaking = true;
      clearTimeout(this.fillerTimer);
      this.ui.state('listening');
    } else if (type === 'input_audio_buffer.speech_stopped') {
      this.userSpeaking = false;
    } else if (type === 'conversation.item.input_audio_transcription.delta') {
      this.ui.line('you', msg.delta || '', true);
    } else if (type === 'conversation.item.input_audio_transcription.completed') {
      const text = String(msg.transcript || '').trim();
      this.ui.line('you', text, false);
      if (text) this.submit(text);
      else if (this.held) { const d = this.held; this.held = null; this.deliver(d); }
    } else if (/^response\.(output_)?audio_transcript\.delta$/.test(type)) {
      if (kind !== 'filler') this.ui.line('interviewer', msg.delta || '', true);
      this.ui.state('speaking');
    } else if (/^response\.(output_)?audio_transcript\.done$/.test(type)) {
      if (kind !== 'filler') {
        this.ui.line('interviewer', msg.transcript || '', false);
        this.api.spoke(this.id, msg.transcript || '').catch(() => {});
      }
    } else if (type === 'output_audio_buffer.stopped' || type === 'response.done') {
      if (kind === 'close' && !this.finishing) {
        // response.done arrives when the words are generated, not when they have
        // been heard; output_audio_buffer.stopped is the one that means "finished".
        clearTimeout(this.closeTimer);
        this.closeTimer = setTimeout(() => this.finish(), type === 'response.done' ? 6000 : 300);
      } else if (!this.busy && !this.closing) {
        this.ui.state('listening');
      }
    } else if (type === 'error') {
      // Cancelling a response that already finished is not worth showing.
      if (!/no active response|cancel/i.test(msg.error?.message || '')) this.ui.error(msg.error?.message || 'The voice reported an error.');
    }
  }

  dropped() {
    if (this.finishing) return;
    this.ui.error('The voice line dropped. You can keep going in text, or start the voice again.');
    this.voice?.hangup();
    this.voice = null;
    this.mode = 'text';
    this.ui.state('listening');
  }

  mute(muted) { this.voice?.mute(muted); }

  /** End now: the interviewer closes, then it is graded. */
  async stop(reason) {
    if (this.closing) return;
    if (reason === 'time' || !this.voice) { this.finish(); return; }
    await this.press('stop');
  }

  async finish() {
    if (this.finishing) return;
    this.finishing = true;
    clearTimeout(this.deadline);
    clearTimeout(this.fillerTimer);
    this.voice?.hangup();
    this.voice = null;
    this.ui.state('grading');
    try {
      const graded = await this.api.finish(this.id);
      this.ui.state('done');
      this.ui.done(graded);
    } catch (err) {
      this.finishing = false;
      this.closing = false;
      this.ui.error(err.message);
      this.ui.state('listening');
    }
  }
}

/** The post-verdict conversation: the voice knows everything now. */
export async function startDebrief(api, id, voiceName, ui) {
  const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const minted = await api.voice(id, 'debrief', voiceName);
  const line = new VoiceLine({
    onEvent: (msg) => {
      if (msg.type === 'conversation.item.input_audio_transcription.completed') ui.line('you', msg.transcript || '', false);
      else if (/^response\.(output_)?audio_transcript\.delta$/.test(msg.type)) ui.line('criti', msg.delta || '', true);
      else if (/^response\.(output_)?audio_transcript\.done$/.test(msg.type)) ui.line('criti', msg.transcript || '', false);
      else if (msg.type === 'error') ui.error(msg.error?.message || 'The voice reported an error.');
    },
    onState: (s) => s === 'dropped' && ui.ended(),
  });
  await line.connect(minted, mic);
  line.begin();
  const timer = setTimeout(() => { line.hangup(); ui.ended(); }, minted.maxMinutes * 60_000);
  return { hangup: () => { clearTimeout(timer); line.hangup(); ui.ended(); }, mute: (m) => line.mute(m) };
}
