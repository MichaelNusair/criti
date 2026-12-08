/**
 * The criti web page. All logic that matters is in client.js; this draws it.
 * Everything is set with textContent: verdicts quote the PR, and the PR is
 * untrusted text.
 */
import { createApi, Interview, startDebrief } from './client.js';

const $ = (sel) => document.querySelector(sel);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const VIEWS = ['locked', 'start', 'study', 'ready', 'talk', 'grading', 'done'];
const STAGES = ['What', 'How', 'Consequences', 'Adversarial', 'Diligence'];
const DIMS = { what: 'What', how: 'How', consequences: 'Consequences', adversarial: 'Adversarial', diligence: 'Diligence' };

// The token arrives in the fragment (never sent to a server) and is kept locally.
const fromHash = new URLSearchParams(location.hash.slice(1)).get('token');
if (fromHash) { localStorage.setItem('criti-token', fromHash); history.replaceState(null, '', location.pathname + location.search); }
const token = localStorage.getItem('criti-token');
const api = createApi('./', token);

let status = null;
let current = null;     // the session being shown
let interview = null;
let debrief = null;
let poller = null;

function show(name) {
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== name;
  $('#error').hidden = true;
}
function fail(message) { const e = $('#error'); e.textContent = message; e.hidden = false; }
function setRef(session) { for (const r of document.querySelectorAll('.ref')) r.textContent = session.target.ref; }

/**
 * No token yet. A local server wants the link it printed; a hosted one (whose
 * health says `auth.kind: 'github'`) offers its sign-in link instead.
 */
async function locked() {
  show('locked');
  const health = await api.health().catch(() => null);
  if (health?.auth?.signIn) {
    $('#locked-token').hidden = true;
    $('#locked-signin').hidden = false;
    $('#sign-in').href = health.auth.signIn;
  }
}

async function boot() {
  if (!token) { locked(); return; }
  try {
    status = await api.status();
  } catch (err) {
    if (err.status === 401) { localStorage.removeItem('criti-token'); locked(); return; }
    fail(err.message);
    return;
  }
  $('#status').textContent = `Claude on ${status.brain.provider} · ${status.voice.configured ? `voice: ${status.voice.model}` : 'text only'} · ${status.profile.interviews} earlier interview(s)`;
  if (status.account) {
    $('#account').hidden = false;
    $('#account-name').textContent = status.account.login;
    $('#sign-out').hidden = !status.account.signOut;
    $('#sign-out').onclick = async (e) => {
      e.preventDefault();
      await fetch(status.account.signOut, { method: 'POST', headers: { 'x-criti-token': token } }).catch(() => {});
      localStorage.removeItem('criti-token');
      location.replace(location.pathname);
    };
  }
  const select = $('#voice-name');
  for (const v of status.voice.voices || []) select.append(new Option(v, v, false, v === (localStorage.getItem('criti-voice') || 'cedar')));
  select.hidden = !status.voice.configured;
  $('#go-voice').hidden = !status.voice.configured;
  $('#voice-note').textContent = status.voice.configured ? 'Use headphones if you can: it hears itself less, and you can interrupt it.' : status.voice.reason;
  const id = new URLSearchParams(location.search).get('session');
  if (id) openSession(id); else home();
}

async function home() {
  current = null;
  show('start');
  history.replaceState(null, '', location.pathname);
  const recent = $('#recent');
  recent.replaceChildren();
  try {
    const list = await api.sessions();
    if (list.length) {
      recent.append(el('h2', 'Recent'));
      const ul = el('ul', null, 'recent');
      for (const s of list) {
        const li = el('li');
        const a = el('a', `${s.target.ref}`);
        a.href = `?session=${s.id}`;
        a.onclick = (e) => { e.preventDefault(); openSession(s.id); };
        li.append(a, el('span', ` ${s.result ? s.result.verdict : s.status} · ${new Date(s.createdAt).toLocaleString()}`, 'muted'));
        ul.append(li);
      }
      recent.append(ul);
    }
  } catch (err) { fail(err.message); }
  renderProfile();
}

async function renderProfile() {
  const box = $('#profile');
  box.replaceChildren();
  const p = await api.profile().catch(() => null);
  if (!p || !p.history.length) { box.append(el('p', 'Nothing yet. After each interview criti notes your strengths and blind spots, and probes the blind spots sooner next time.', 'muted')); return; }
  if (p.strengths.length) box.append(el('p', `Strong at: ${p.strengths.join('; ')}`));
  if (p.blind_spots.length) box.append(el('p', `Blind spots: ${p.blind_spots.join('; ')}`));
  if (p.style) box.append(el('p', `How you explain: ${p.style}`));
  box.append(el('p', `${p.history.length} interview(s).`, 'muted'));
}

$('#profile-clear').onclick = async () => {
  if (!confirm('Forget everything criti has learned about you?')) return;
  await api.clearProfile();
  renderProfile();
};

$('#start-form').onsubmit = async (e) => {
  e.preventDefault();
  const button = e.submitter; button.disabled = true;
  try {
    const s = await api.create($('#target').value);
    openSession(s.id);
  } catch (err) { fail(err.message); } finally { button.disabled = false; }
};

async function openSession(id) {
  clearInterval(poller);
  history.replaceState(null, '', `?session=${id}`);
  let s;
  try { s = await api.get(id); } catch (err) { fail(err.message); home(); return; }
  current = s;
  setRef(s);
  if (s.status === 'studying') {
    show('study');
    const tick = async () => {
      const now = await api.get(id).catch(() => null);
      if (!now) return;
      $('#reads').textContent = now.reads ? `${now.reads} reads so far${now.localCheckout ? ', in your local checkout' : ''}.` : 'Starting…';
      if (now.status !== 'studying') { clearInterval(poller); openSession(id); }
    };
    tick();
    poller = setInterval(tick, 2000);
  } else if (s.status === 'ready') {
    show('ready');
  } else if (s.status === 'interviewing') {
    show('ready');
    $('#voice-note').textContent = 'This interview was interrupted. Start again and it picks up where it left off.';
  } else if (s.status === 'done') {
    renderDone(s);
  } else if (s.status === 'grading') {
    show('grading');
    poller = setInterval(async () => { const now = await api.get(id).catch(() => null); if (now?.status === 'done') { clearInterval(poller); renderDone(now); } }, 3000);
  } else {
    fail(s.error || `This session ${s.status}.`);
    home();
  }
}

// ---- the interview ----

const transcript = $('#transcript');
function lineInto(box, who, text, partial) {
  const last = box.lastElementChild;
  if (last && last.dataset.who === who && last.dataset.partial === '1') {
    last.querySelector('.text').textContent = partial ? last.querySelector('.text').textContent + text : (text || last.querySelector('.text').textContent);
    last.dataset.partial = partial ? '1' : '0';
  } else {
    if (!text) return;
    const row = el('p', null, `line ${who}`);
    row.dataset.who = who;
    row.dataset.partial = partial ? '1' : '0';
    row.append(el('span', who === 'you' ? 'You' : 'criti', 'who'), el('span', text, 'text'));
    box.append(row);
  }
  box.scrollTop = box.scrollHeight;
}

const STATE_TEXT = {
  connecting: 'Connecting…', listening: 'Listening', thinking: 'Thinking…', speaking: 'Speaking',
  waiting: 'Take your time — say "I\'m back" or press it', grading: 'Writing up…', done: 'Done',
};

function ui() {
  return {
    line: (who, text, partial) => lineInto(transcript, who, text, partial),
    state: (name) => {
      $('#talk-state').textContent = STATE_TEXT[name] || name;
      $('#talk-state').dataset.state = name;
      if (name === 'grading') show('grading');
    },
    point: (path) => {
      const p = $('#pointer');
      p.replaceChildren(el('span', 'Look at '), el('code', path));
      p.hidden = false;
    },
    stage: (name) => {
      for (const li of $('#stages').children) li.classList.toggle('on', STAGES.indexOf(li.textContent) <= STAGES.indexOf(name));
    },
    done: (s) => { interview = null; current = s; renderDone(s); },
    error: (m) => fail(m),
  };
}

function beginTalk(mode) {
  show('talk');
  transcript.replaceChildren();
  $('#pointer').hidden = true;
  $('#scorecard-mini').textContent = '';
  $('#stages').replaceChildren(...STAGES.map((s) => el('li', s)));
  for (const t of current.transcript || []) lineInto(transcript, t.who, t.text, false);
  $('#text-form').hidden = mode !== 'text';
  $('#mute').hidden = mode !== 'voice';
  interview = new Interview(api, current, ui());
  return interview;
}

$('#go-voice').onclick = async () => {
  const voiceName = $('#voice-name').value;
  localStorage.setItem('criti-voice', voiceName);
  const iv = beginTalk('voice');
  try {
    await iv.startVoice(voiceName);
  } catch (err) {
    fail(`${err.message} You can type instead.`);
    $('#text-form').hidden = false;
    iv.mode = 'text';
    if (!transcript.children.length) await iv.startText().catch((e) => fail(e.message));
  }
};

$('#go-text').onclick = async () => {
  const iv = beginTalk('text');
  try { await iv.startText(); } catch (err) { fail(err.message); }
  $('#text-input').focus();
};

$('#text-form').onsubmit = (e) => {
  e.preventDefault();
  const input = $('#text-input');
  interview?.submit(input.value);
  input.value = '';
};

for (const b of document.querySelectorAll('[data-cmd]')) b.onclick = () => interview?.press(b.dataset.cmd);
$('#stop').onclick = () => interview?.stop();
$('#mute').onclick = () => {
  const muted = $('#mute').textContent === 'Mute';
  interview?.mute(muted);
  $('#mute').textContent = muted ? 'Unmute' : 'Mute';
};
$('#scores').onclick = async () => {
  const s = await api.scores(current.id).catch(() => null);
  if (!s?.scores) { $('#scorecard-mini').textContent = 'No scores yet.'; return; }
  $('#scorecard-mini').textContent = Object.entries(s.scores).map(([k, v]) => `${DIMS[k]} ${v < 0 ? '–' : v}`).join(' · ');
};

// ---- the verdict ----

function renderDone(s) {
  show('done');
  setRef(s);
  const r = s.result;
  const v = $('#verdict');
  v.textContent = r.verdict;
  v.dataset.verdict = r.verdict;
  $('#verdict-why').textContent = r.verdict === 'READY'
    ? `You've shown you understand what you're merging (risk tier: ${s.riskTier}).`
    : r.verdict === 'BLOCKED' ? 'A red flag blocks it, whatever the scores. See below.'
      : `Below the bar for a ${s.riskTier}-risk change: ${r.short.map((x) => `${DIMS[x.dimension]} ${x.got}/${x.need}`).join(', ')}.`;

  const table = $('#scorecard');
  table.replaceChildren();
  for (const [k, label] of Object.entries(DIMS)) {
    const tr = el('tr');
    tr.append(el('th', label), el('td', String(r.scores[k]), 'score'), el('td', r.reasons[k]));
    table.append(tr);
  }

  const f = $('#findings');
  f.replaceChildren();
  const section = (title, items, fmt) => {
    f.append(el('h2', title));
    if (!items.length) { f.append(el('p', 'None.', 'muted')); return; }
    const ul = el('ul');
    for (const it of items) ul.append(el('li', fmt(it)));
    f.append(ul);
  };
  if (r.red_flags.length) section('Red flags', r.red_flags, (x) => `${x.flag}${x.cleared ? ' (cleared)' : ''}: ${x.evidence}`);
  section('What you missed', r.missed, (x) => `${x.what} (${x.where})`);
  section('Suspected bugs in the PR', r.suspected_bugs, (x) => `[${x.confidence}] ${x.bug} (${x.where})`);
  f.append(el('h2', 'Is the PR itself fit to merge?'), el('p', r.pr_note));
  section('Before you merge', r.next_steps, (x) => x);
  $('#verdict-path').textContent = `${s.verdictPath ? `Saved to ${s.verdictPath}. ` : ''}The verdict is for head ${s.target.headSha.slice(0, 10)} only.`;
  $('#debrief').hidden = !status?.voice.configured;
  $('#debrief-transcript').replaceChildren();
}

$('#debrief').onclick = async () => {
  $('#debrief').hidden = true;
  $('#debrief-end').hidden = false;
  const box = $('#debrief-transcript');
  try {
    debrief = await startDebrief(api, current.id, $('#voice-name').value, {
      line: (who, text, partial) => lineInto(box, who, text, partial),
      error: (m) => fail(m),
      ended: () => { $('#debrief').hidden = false; $('#debrief-end').hidden = true; },
    });
  } catch (err) {
    fail(err.message);
    $('#debrief').hidden = false;
    $('#debrief-end').hidden = true;
  }
};
$('#debrief-end').onclick = () => { debrief?.hangup(); debrief = null; };
$('#again').onclick = () => { debrief?.hangup(); home(); };

boot();
