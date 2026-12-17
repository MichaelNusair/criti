import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.CRITI_HOME = mkdtempSync(join(tmpdir(), 'criti-test-'));

const { decide } = await import('../src/rubric.js');
const { parseTarget, repoFromRemote } = await import('../src/target.js');
const { createEngine, publicView } = await import('../src/sessions.js');
const { createApp, loadToken } = await import('../src/server.js');
const mintVoiceModule = await import('../src/voice.js');
const { mintVoice, interviewInstructions } = mintVoiceModule;
const { normalizeSteer, STEER_SCHEMA, earlyFields } = await import('../src/interviewer.js');
const { GRADE_SCHEMA } = await import('../src/grader.js');
const { parseBriefing, studyArgs } = await import('../src/study.js');
const { loadProfile } = await import('../src/profile.js');
const { createServer } = await import('node:http');

const TARGET = { repo: 'acme/shop', number: 42, url: 'https://github.com/acme/shop/pull/42', headSha: 'abc123def456', base: 'main', ref: 'acme/shop#42' };
const BRIEFING = 'RESOLVED: acme/shop#42\n\n**RISK TIER:** `medium` — touches checkout.\n\nTRUTH: secret answer key about retryWithBackoff.';

/** A brain that answers from a script, and records what it was asked. */
function fakeBrain(steers, graded) {
  const calls = [];
  return {
    config: { provider: 'fake', model: 'fake' },
    calls,
    async think(req) {
      calls.push(req);
      if (req.schema === GRADE_SCHEMA) return graded;
      return steers.shift();
    },
  };
}

const steer = (over = {}) => ({
  stage: 'What', note: 'n', scores: { what: 3, how: -1, consequences: -1, adversarial: -1, diligence: -1 },
  red_flags: [], action: 'ask', probe: 'p', line: 'Where does that happen?', point_at: '', ...over,
});

const GRADED = {
  scores: ['what', 'how', 'consequences', 'adversarial', 'diligence'].map((d) => ({ dimension: d, score: 3, reason: `ok ${d}` })),
  red_flags: [], missed: [{ what: 'retry cap', where: 'src/retry.js:10' }],
  suspected_bugs: [{ bug: 'off by one', where: 'src/retry.js:12', confidence: 'medium' }],
  pr_note: 'Fine to merge after the fix.', next_steps: ['Read src/retry.js'], spoken_summary: 'You did well.',
  profile: { strengths: ['clear on data flow'], blind_spots: ['skips rollback'], style: 'Concrete.' },
};

function engineWith(brain) {
  return createEngine({
    brain,
    resolve: async () => TARGET,
    checkoutFor: async () => null,
    study: async (_t, { onProgress }) => { onProgress({ reads: 3 }); return { briefing: BRIEFING, ...parseBriefing(BRIEFING) }; },
  });
}

const settle = () => new Promise((r) => setTimeout(r, 20));

test('the pass bar follows rubric.md', () => {
  const all = (n) => ({ what: n, how: n, consequences: n, adversarial: n, diligence: n });
  assert.equal(decide('low', { ...all(2), what: 3 }).verdict, 'READY');
  assert.equal(decide('low', all(2)).verdict, 'NOT YET');
  assert.equal(decide('medium', all(3)).verdict, 'READY');
  assert.equal(decide('high', all(3)).verdict, 'NOT YET');
  assert.equal(decide('high', { ...all(3), consequences: 4, diligence: 4 }).verdict, 'READY');
  assert.equal(decide('low', all(4), [{ flag: 'x', cleared: false }]).verdict, 'BLOCKED');
  assert.equal(decide('low', all(4), [{ flag: 'x', cleared: true }]).verdict, 'READY');
  assert.deepEqual(decide('medium', { ...all(3), how: 1 }).short, [{ dimension: 'how', got: 1, need: 3 }]);
});

test('targets parse from links, refs and numbers', () => {
  assert.deepEqual(parseTarget('https://github.com/a/b/pull/7/files'), { repo: 'a/b', number: 7 });
  assert.deepEqual(parseTarget('a/b#7'), { repo: 'a/b', number: 7 });
  assert.deepEqual(parseTarget('#7'), { repo: null, number: 7 });
  assert.throws(() => parseTarget('rm -rf /'));
  assert.equal(repoFromRemote('git@github.com:a/b.git'), 'a/b');
  assert.equal(repoFromRemote('https://github.com/a/b'), 'a/b');
});

test('the study is read-only and refuses anything else without asking', () => {
  const args = studyArgs();
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.equal(args[args.indexOf('--setting-sources') + 1], '');      // no settings file can widen it
  const allowed = args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--add-dir'));
  for (const rule of allowed) assert.doesNotMatch(rule, /push|commit|checkout|comment|review|git merge(?!-base)|gh pr merge|gh api|Write|Edit/);
  assert.equal(parseBriefing(BRIEFING).riskTier, 'medium');
});

test('a hint caps the dimension at 3, and junk is clamped', () => {
  const s = normalizeSteer({ ...steer(), scores: { what: 4, how: 9, consequences: 2, adversarial: -5, diligence: 1 }, action: 'dance' }, ['what']);
  assert.deepEqual(s.scores, { what: 3, how: 4, consequences: 2, adversarial: -1, diligence: 1 });
  assert.equal(s.action, 'ask');
});

test('the spoken fields are read out of the stream as soon as they are complete', () => {
  const full = JSON.stringify({ action: 'ask', line: 'Say "why", then: where?', point_at: 'src/a.ts', stage: 'How', note: 'x', scores: {}, red_flags: [] });
  assert.equal(earlyFields(full.slice(0, full.indexOf('point_at'))), null);
  const cut = full.slice(0, full.indexOf('"note"'));
  assert.deepEqual(earlyFields(cut), { action: 'ask', line: 'Say "why", then: where?', point_at: 'src/a.ts', stage: 'How' });
  assert.deepEqual(Object.keys(STEER_SCHEMA.properties).slice(0, 4), ['action', 'line', 'point_at', 'stage']);
});

test('a streaming brain answers before the notes are done, and the notes land after', async () => {
  let finishNotes;
  const notesDone = new Promise((r) => { finishNotes = r; });
  const decision = steer({ line: 'Which file is that?', scores: { ...steer().scores, how: 2 } });
  const text = JSON.stringify({ action: decision.action, line: decision.line, point_at: '', stage: 'How', note: decision.note, scores: decision.scores, red_flags: [] });
  const brain = {
    config: { provider: 'fake', model: 'fake' },
    async think({ onText }) {
      onText?.(text.slice(0, text.indexOf('"note"')));
      await notesDone;
      onText?.(text);
      return JSON.parse(text);
    },
  };
  const engine = engineWith(brain);
  const s = await engine.create('x');
  await settle();
  await engine.open(s.id);
  const reply = await engine.answer(s.id, 'It retries.');   // resolves while the notes are pending
  assert.equal(reply.line, 'Which file is that?');
  assert.equal(s.notes, null);
  finishNotes();
  await settle();
  assert.equal(s.notes.scores.how, 2);
});

test('schemas are strict enough for structured outputs', () => {
  const walk = (node) => {
    if (node?.type === 'object') {
      assert.equal(node.additionalProperties, false);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort());
      Object.values(node.properties).forEach(walk);
    }
    if (node?.type === 'array') walk(node.items);
  };
  walk(STEER_SCHEMA);
  walk(GRADE_SCHEMA);
});

test('a text interview runs from study to verdict, and the briefing stays private', async () => {
  const brain = fakeBrain([steer(), steer({ action: 'close', line: 'Thanks, writing up my notes.' })], GRADED);
  const engine = engineWith(brain);
  const s = await engine.create('acme/shop#42');
  await settle();
  assert.equal(s.status, 'ready');

  const before = publicView(s);
  assert.equal(before.result, null);
  assert.equal(before.riskTier, null);
  assert.doesNotMatch(JSON.stringify(before), /secret answer key|retryWithBackoff/);

  const open = await engine.open(s.id);
  assert.match(open.line, /pull request 42 in acme\/shop/);
  assert.doesNotMatch(open.line, /retry/i);

  const first = await engine.answer(s.id, 'It adds retries to checkout.');
  assert.equal(first.action, 'ask');
  assert.match(brain.calls[0].system[1], /secret answer key/);        // the brain sees the briefing
  assert.match(brain.calls[0].prompt, /PERSON: It adds retries/);

  await engine.command(s.id, 'hint');
  assert.deepEqual(s.hinted, ['what']);

  const done = await engine.finish(s.id);
  assert.equal(done.status, 'done');
  assert.equal(done.result.scores.what, 3);
  assert.equal(done.result.verdict, 'READY');
  assert.equal(done.result.suspected_bugs.length, 1);
  assert.match(readFileSync(done.verdictPath, 'utf8'), /abc123def456/);
  assert.equal(statSync(done.verdictPath).mode & 0o777, 0o600);

  const profile = await loadProfile();
  assert.deepEqual(profile.blind_spots, ['skips rollback']);
  assert.equal(profile.history.at(-1).verdict, 'READY');
});

test('a late decision is dropped when a newer answer has arrived', async () => {
  let release;
  const slow = new Promise((r) => { release = r; });
  const brain = {
    config: { provider: 'fake', model: 'fake' },
    n: 0,
    async think() { this.n += 1; if (this.n === 1) await slow; return steer({ line: `line ${this.n}` }); },
  };
  const engine = engineWith(brain);
  const s = await engine.create('x');
  await settle();
  await engine.open(s.id);
  const first = engine.answer(s.id, 'one');
  await settle();
  const second = engine.answer(s.id, 'one, and also two');   // waits for the first turn's notes
  release();
  assert.equal((await first).stale, true);
  assert.equal((await second).line, 'line 2');
  assert.equal(s.transcript.filter((t) => t.who === 'interviewer').length, 2);  // opening + line 2
});

test('what the voice actually said replaces the planned line', async () => {
  const engine = engineWith(fakeBrain([steer()], GRADED));
  const s = await engine.create('x');
  await settle();
  await engine.open(s.id);
  await engine.answer(s.id, 'hi');
  await engine.spoke(s.id, 'OK. So where does that happen?');
  assert.equal(s.transcript.at(-1).text, 'OK. So where does that happen?');
  assert.equal(s.transcript.at(-1).planned, false);
});

let base;
let token;
before(async () => {
  token = await loadToken();
  const engine = engineWith(fakeBrain(Array.from({ length: 5 }, () => steer()), GRADED));
  const app = createApp({
    engine, token, brainInfo: { provider: 'fake', model: 'fake' },
    provider: () => null,
    mint: async () => ({ value: 'ek_test' }),
  });
  const server = createServer(app).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  server.unref();
});

test('the API refuses callers without the token', async () => {
  assert.equal((await fetch(`${base}/api/status`)).status, 401);
  assert.equal((await fetch(`${base}/api/sessions`, { method: 'POST', body: '{"target":"a/b#1"}' })).status, 401);
  assert.equal((await fetch(`${base}/api/status`, { headers: { 'x-criti-token': 'nope' } })).status, 401);
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  assert.equal(statSync(join(process.env.CRITI_HOME, 'token')).mode & 0o777, 0o600);
});

test('the page is served, and only an extension origin gets CORS', async () => {
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>criti<\/title>/);
  const ext = await fetch(`${base}/api/health`, { headers: { origin: `chrome-extension://${'a'.repeat(32)}` } });
  assert.equal(ext.headers.get('access-control-allow-origin'), `chrome-extension://${'a'.repeat(32)}`);
  const site = await fetch(`${base}/api/health`, { headers: { origin: 'https://evil.example' } });
  assert.equal(site.headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(`${base}/../package.json`)).status, 404);
});

test('a session runs over HTTP', async () => {
  const h = { 'x-criti-token': token, 'Content-Type': 'application/json' };
  const created = await (await fetch(`${base}/api/sessions`, { method: 'POST', headers: h, body: JSON.stringify({ target: 'acme/shop#42' }) })).json();
  await settle();
  const view = await (await fetch(`${base}/api/sessions/${created.id}`, { headers: h })).json();
  assert.equal(view.status, 'ready');
  assert.equal(view.briefing, undefined);
  const status = await (await fetch(`${base}/api/status`, { headers: h })).json();
  assert.equal(status.voice.configured, false);
  const early = await fetch(`${base}/api/sessions/${created.id}/voice`, { method: 'POST', headers: h, body: '{"mode":"debrief"}' });
  assert.equal(early.status, 409);       // no debrief, and no briefing, before the verdict
  await fetch(`${base}/api/sessions/${created.id}/open`, { method: 'POST', headers: h });
  const turn = await (await fetch(`${base}/api/sessions/${created.id}/answer`, { method: 'POST', headers: h, body: '{"text":"It adds retries."}' })).json();
  assert.equal(turn.line, 'Where does that happen?');
});

test('the interview voice is minted without the briefing and never replies on its own', async () => {
  let sent;
  const fetchImpl = async (_url, init) => { sent = JSON.parse(init.body); return new Response(JSON.stringify({ value: 'ek_1' }), { status: 200 }); };
  const provider = { kind: 'openai', model: 'gpt-realtime', secretsUrl: 'x', callUrl: 'y', headers: {} };
  const session = { target: TARGET, briefing: BRIEFING, riskTier: 'medium', transcript: [] };
  const minted = await mintVoice(session, { mode: 'interview', voice: 'marin' }, { provider, fetchImpl });
  assert.equal(minted.value, 'ek_1');
  assert.equal(sent.session.audio.input.turn_detection.create_response, false);
  assert.doesNotMatch(sent.session.instructions, /secret answer key/);
  assert.equal(sent.session.instructions, interviewInstructions());
  assert.equal(sent.session.audio.output.voice, 'marin');
  assert.ok(sent.expires_after.seconds <= 120);
});

test('the page uses only relative URLs, so it works behind a path prefix', () => {
  for (const f of ['index.html', 'app.js', 'client.js']) {
    const text = readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /(href|src)="\/|fetch\(['"`]\/|['"`]\/api\//, f);
  }
});

test('with accounts, each caller gets their own engine, and paths can be hidden', async () => {
  const homes = { ann: mkdtempSync(join(tmpdir(), 'criti-ann-')), bob: mkdtempSync(join(tmpdir(), 'criti-bob-')) };
  const engines = Object.fromEntries(Object.entries(homes).map(([who, dir]) => [who, createEngine({
    brain: fakeBrain([steer()], GRADED),
    home: () => dir,
    resolve: async () => TARGET,
    checkoutFor: async () => null,
    study: async () => ({ briefing: BRIEFING, ...parseBriefing(BRIEFING) }),
  })]));
  const app = createApp({
    auth: { kind: 'github', signIn: '/auth/github/start' },
    authenticate: (req) => {
      const who = req.headers['x-criti-token'];
      return engines[who] ? { engine: engines[who], account: { login: who }, hidePaths: true } : null;
    },
    brainInfo: { provider: 'fake', model: 'fake' },
    provider: () => null,
  });
  const server = createServer(app).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.auth.signIn, '/auth/github/start');
    const locked = await fetch(`${url}/api/status`, { headers: { 'x-criti-token': 'eve' } });
    assert.equal(locked.status, 401);
    assert.match((await locked.json()).error, /signed out/);

    const ann = { 'x-criti-token': 'ann', 'Content-Type': 'application/json' };
    const created = await (await fetch(`${url}/api/sessions`, { method: 'POST', headers: ann, body: '{"target":"acme/shop#42"}' })).json();
    const status = await (await fetch(`${url}/api/status`, { headers: ann })).json();
    assert.equal(status.account.login, 'ann');
    assert.equal((await fetch(`${url}/api/sessions/${created.id}`, { headers: { 'x-criti-token': 'bob' } })).status, 404);
    assert.equal((await (await fetch(`${url}/api/sessions`, { headers: { 'x-criti-token': 'bob' } })).json()).length, 0);
    assert.ok(statSync(join(homes.ann, 'sessions', `${created.id}.json`)));
  } finally { server.close(); }
});

test('a profile lives in the home it is given', async () => {
  const { saveProfile, loadProfile: load, EMPTY_PROFILE } = await import('../src/profile.js');
  const dir = mkdtempSync(join(tmpdir(), 'criti-home-'));
  await saveProfile({ ...EMPTY_PROFILE, style: 'terse', history: [{}] }, dir);
  assert.equal((await load(dir)).style, 'terse');
  assert.equal((await load()).style === 'terse', false);
});

test('a voice budget is per account and refunds a failed mint', () => {
  const { voiceBudget } = mintVoiceModule;
  const a = voiceBudget(1); const b = voiceBudget(1);
  const refund = a();
  assert.throws(() => a(), /limit is 1/);
  b();                                   // another account's budget is untouched
  refund();
  a();
});

test('the study can only fetch from origin and clone from GitHub', () => {
  const args = studyArgs('/cache/ann');
  assert.ok(args.includes('/cache/ann'));
  const bash = args.filter((a) => a.startsWith('Bash(git fetch') || a.startsWith('Bash(git clone'));
  assert.deepEqual(bash, ['Bash(git fetch)', 'Bash(git fetch origin:*)']);    // no clone: criti clones
});

test('criti makes the clone itself, with fixed arguments, or fetches into it', async () => {
  const { cacheClone } = await import('../src/study.js');
  const cacheDir = mkdtempSync(join(tmpdir(), 'criti-cache-'));
  const calls = [];
  const run = async (cmd, args) => { calls.push([cmd, ...args]); };
  assert.equal(await cacheClone('acme/shop', { cacheDir, run }), join(cacheDir, 'acme-shop'));
  const clone = calls[0];
  assert.ok(clone.includes('--no-checkout') && clone.includes('--filter=blob:none'));
  assert.equal(clone.at(-2), 'https://github.com/acme/shop.git');
  assert.ok(clone.includes('core.hooksPath=/dev/null'));
  assert.equal(await cacheClone('acme/../etc', { cacheDir, run }), null);
  assert.equal(await cacheClone('x/--upload-pack=sh', { cacheDir, run }), null);
  assert.equal(calls.length, 1);
  const { mkdirSync: mk } = await import('node:fs');
  mk(join(cacheDir, 'acme-shop', '.git'), { recursive: true });
  calls.length = 0;
  await cacheClone('acme/shop', { cacheDir, run });
  assert.deepEqual(calls[0].slice(-4), ['-C', join(cacheDir, 'acme-shop'), 'fetch', '--quiet', 'origin'].slice(-4));
  assert.equal(await cacheClone('acme/shop', { cacheDir, run: async () => { throw new Error('no access'); } }), null);
});

test('a study can run through a launcher, with its own environment and cache', async () => {
  const { study } = await import('../src/study.js');
  const cacheDir = mkdtempSync(join(tmpdir(), 'criti-cache-'));
  // Stands in for a sandbox launcher: echoes what it was given as the briefing.
  const fake = "let i='';process.stdin.on('data',d=>i+=d).on('end',()=>{const a=process.argv.slice(1);"
    + "console.log(JSON.stringify({type:'result',result:'RISK TIER: high\\n'+JSON.stringify({token:process.env.GH_TOKEN,cwd:process.cwd(),addDir:a[a.indexOf('--add-dir')+1],prompt:i.length>0})}))})";
  const { briefing, riskTier } = await study(TARGET, { bin: process.execPath, binArgs: ['-e', fake, '--'], env: { GH_TOKEN: 'gho_ann' }, cacheDir, clone: async () => null });
  const seen = JSON.parse(briefing.split('\n')[1]);
  assert.equal(riskTier, 'high');
  assert.deepEqual(seen, { token: 'gho_ann', cwd: cacheDir, addDir: cacheDir, prompt: true });
});

test('brain: Claude Code login unless an API key or Bedrock is set', async () => {
  const { brainConfig } = await import('../src/brain.js');
  assert.equal(brainConfig({}).provider, 'claude-code');
  assert.equal(brainConfig({ ANTHROPIC_API_KEY: 'k' }).provider, 'anthropic');
  assert.equal(brainConfig({ CRITI_BRAIN: 'anthropic' }).provider, 'anthropic');
  assert.equal(brainConfig({ CLAUDE_CODE_USE_BEDROCK: '1' }).provider, 'bedrock');
  assert.equal(brainConfig({ ANTHROPIC_API_KEY: 'k', CRITI_BRAIN: 'claude-code' }).provider, 'claude-code');
});
