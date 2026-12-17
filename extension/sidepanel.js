/**
 * The side panel: the same interview as the web page, beside the PR.
 * `client.js` is copied in from web/ by `npm run build:extension`.
 */
import { createApi, Interview, startDebrief } from './client.js';

const $ = (s) => document.querySelector(s);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const VIEWS = ['setup', 'pick', 'study', 'ready', 'talk', 'grading', 'done'];
const DIMS = { what: 'What', how: 'How', consequences: 'Consequences', adversarial: 'Adversarial', diligence: 'Diligence' };
const PR = /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/;
/** criti cloud: the hosted server. The app lives under app/, sign-in under auth/. */
const CLOUD = 'https://criti.strikelabs.tech/';

let server = null;       // { base, token }
let api = null;
let status = null;
let tab = null;          // { id, pr }
let session = null;
let interview = null;
let debrief = null;
let poller = null;
/** The tab this panel belongs to (background.js opens one panel per tab). */
const OWN_TAB = Number(new URLSearchParams(location.search).get('tab')) || null;

const show = (name) => { for (const v of VIEWS) $(`#view-${v}`).hidden = v !== name; $('#error').hidden = true; };
const fail = (m) => { $('#error').textContent = m; $('#error').hidden = false; };
const store = (o) => chrome.storage.local.set(o);
const load = (k) => chrome.storage.local.get(k).then((r) => r[k]);

/** "https://host/proxy/8787/#token=abc" → { base, token }. */
function parseLink(text) {
  const url = new URL(String(text).trim());
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  if (!token) throw new Error('That link has no #token=… on the end. Copy the whole line criti printed.');
  url.hash = '';
  url.search = '';
  return { base: url.href.replace(/\/?$/, '/'), token };
}

async function connect() {
  server = await load('server');
  if (!server) { show('setup'); return; }
  api = createApi(server.base, server.token);
  try {
    status = await api.status();
  } catch (err) {
    fail(err.status === 401 ? err.message : `Could not reach criti at ${server.base}: ${err.message}`);
    show('setup');
    if (!server.base.startsWith(CLOUD)) { $('#link').value = `${server.base}#token=${server.token}`; $('#own-server').open = true; }
    return;
  }
  $('#status').textContent = [status.account?.login, status.voice.configured ? `voice: ${status.voice.model}` : 'text only'].filter(Boolean).join(' · ');
  $('#sign-out').hidden = !status.account?.signOut;
  $('#go-voice').hidden = !status.voice.configured;
  await followTab();
}

$('#save').onclick = async () => {
  try {
    const next = parseLink($('#link').value);
    const origin = new URL(next.base).origin;
    if (origin.startsWith('https:')) {
      const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
      if (!granted) throw new Error(`criti needs permission to talk to ${origin}.`);
    }
    await store({ server: next });
    connect();
  } catch (err) { fail(err.message); }
};
/**
 * Sign in to criti cloud: GitHub's sign-in in a popup, which ends on this
 * extension's own chromiumapp.org address with the token in the fragment.
 */
$('#cloud').onclick = async () => {
  try {
    const origin = new URL(CLOUD).origin;
    const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
    if (!granted) throw new Error(`criti needs permission to talk to ${origin}.`);
    const redirect = chrome.identity.getRedirectURL('criti');
    const back = await chrome.identity.launchWebAuthFlow({
      url: `${CLOUD}auth/github/start?redirect=${encodeURIComponent(redirect)}`, interactive: true,
    });
    const token = new URLSearchParams(new URL(back).hash.slice(1)).get('token');
    if (!token) throw new Error('Sign-in did not finish. Try again.');
    await store({ server: { base: `${CLOUD}app/`, token } });
    connect();
  } catch (err) { fail(err.message); }
};
$('#sign-out').onclick = async (e) => {
  e.preventDefault();
  if (status?.account?.signOut) {
    await fetch(new URL(status.account.signOut, server.base), { method: 'POST', headers: { 'x-criti-token': server.token } }).catch(() => {});
  }
  await chrome.storage.local.remove(['server', 'sessions']);
  server = null; api = null; status = null;
  $('#status').textContent = '';
  $('#sign-out').hidden = true;
  show('setup');
};
$('#settings').onclick = (e) => {
  e.preventDefault();
  show('setup');
  if (server && !server.base.startsWith(CLOUD)) { $('#link').value = `${server.base}#token=${server.token}`; $('#own-server').open = true; }
};

/** Which PR this panel's tab is on, and whether there is a session for it already. */
async function followTab() {
  if (interview || debrief) return;           // never switch away mid-conversation
  const active = OWN_TAB
    ? await chrome.tabs.get(OWN_TAB).catch(() => null)
    : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  const pr = active?.url?.match(PR)?.[0] || null;
  tab = { id: active?.id, pr };
  if (!api) return;
  if (!pr) { show('pick'); $('#pr-here').textContent = ''; $('#start').hidden = true; $('#not-pr').hidden = false; return; }
  const known = (await load('sessions')) || {};
  if (known[pr]) {
    try { return openSession(await api.get(known[pr])); } catch { /* gone; offer a new one */ }
  }
  show('pick');
  $('#pr-here').textContent = pr.replace('https://github.com/', '').replace('/pull/', '#');
  $('#start').hidden = false;
  $('#not-pr').hidden = true;
}
// A panel follows only its own tab: switching tabs shows that tab's panel instead.
if (!OWN_TAB) chrome.tabs.onActivated.addListener(followTab);
chrome.tabs.onUpdated.addListener((id, info) => { if (info.url && (!OWN_TAB || id === OWN_TAB)) followTab(); });

$('#start').onclick = async () => {
  try {
    const s = await api.create(tab.pr);
    const known = (await load('sessions')) || {};
    known[tab.pr] = s.id;
    await store({ sessions: known });
    openSession(s);
  } catch (err) { fail(err.message); }
};

function openSession(s) {
  clearInterval(poller);
  session = s;
  for (const r of document.querySelectorAll('.ref')) r.textContent = s.target.ref;
  if (s.status === 'studying') {
    show('study');
    poller = setInterval(async () => {
      const now = await api.get(s.id).catch(() => null);
      if (!now) return;
      $('#reads').textContent = now.reads ? `${now.reads} reads so far.` : 'Starting…';
      if (now.status !== 'studying') openSession(now);
    }, 2000);
  } else if (s.status === 'ready' || s.status === 'interviewing') {
    show('ready');
  } else if (s.status === 'done') {
    renderDone(s);
  } else if (s.status === 'grading') {
    show('grading');
    poller = setInterval(async () => { const now = await api.get(s.id).catch(() => null); if (now?.status === 'done') openSession(now); }, 3000);
  } else {
    fail(s.error || `This session ${s.status}.`);
    show('pick');
  }
}

// ---- talking ----

function lineInto(box, who, text, partial) {
  const last = box.lastElementChild;
  if (last && last.dataset.who === who && last.dataset.partial === '1') {
    const t = last.querySelector('.text');
    t.textContent = partial ? t.textContent + text : (text || t.textContent);
    last.dataset.partial = partial ? '1' : '0';
  } else if (text) {
    const row = el('p', null, `line ${who}`);
    row.dataset.who = who;
    row.dataset.partial = partial ? '1' : '0';
    row.append(el('span', who === 'you' ? 'You' : 'criti', 'who'), el('span', text, 'text'));
    box.append(row);
  }
  box.scrollTop = box.scrollHeight;
}

const STATE_TEXT = { connecting: 'Connecting…', listening: 'Listening', thinking: 'Thinking…', speaking: 'Speaking', waiting: 'Take your time', grading: 'Writing up…', done: 'Done' };

const ui = {
  line: (who, text, partial) => lineInto($('#transcript'), who, text, partial),
  state: (n) => { $('#talk-state').textContent = STATE_TEXT[n] || n; $('#talk-state').dataset.state = n; if (n === 'grading') show('grading'); },
  stage: (n) => { $('#stage').textContent = n; },
  point: (path) => {
    $('#pointer').replaceChildren(el('span', 'Look at '), el('code', path));
    $('#pointer').hidden = false;
    if (tab?.id) chrome.tabs.sendMessage(tab.id, { type: 'criti-point', path }).catch(() => {});
  },
  done: (s) => { interview = null; renderDone(s); },
  error: fail,
};

function beginTalk(mode) {
  show('talk');
  $('#transcript').replaceChildren();
  $('#pointer').hidden = true;
  $('#text-form').hidden = mode !== 'text';
  interview = new Interview(api, session, ui);
  return interview;
}

/** Side panels cannot show the microphone prompt; a tab can, once. */
async function micAllowed() {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const t of s.getTracks()) t.stop();
    return true;
  } catch {
    chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });
    fail('Allow the microphone in the tab that just opened, then press Start talking again.');
    return false;
  }
}

$('#go-voice').onclick = async () => {
  if (!(await micAllowed())) return;
  const iv = beginTalk('voice');
  try { await iv.startVoice(localStorage.getItem('criti-voice') || 'cedar'); } catch (err) {
    fail(`${err.message} You can type instead.`);
    $('#text-form').hidden = false;
    iv.mode = 'text';
  }
};
$('#go-text').onclick = async () => { const iv = beginTalk('text'); try { await iv.startText(); } catch (err) { fail(err.message); } };
$('#text-form').onsubmit = (e) => { e.preventDefault(); interview?.submit($('#text-input').value); $('#text-input').value = ''; };
for (const b of document.querySelectorAll('[data-cmd]')) b.onclick = () => interview?.press(b.dataset.cmd);
$('#stop').onclick = () => interview?.stop();

// ---- the verdict ----

function renderDone(s) {
  session = s;
  show('done');
  const r = s.result;
  $('#verdict').textContent = `${r.verdict} · ${s.target.ref}`;
  $('#verdict').dataset.verdict = r.verdict;
  $('#verdict-why').textContent = r.verdict === 'READY' ? 'You showed you understand what you are merging.'
    : r.verdict === 'BLOCKED' ? 'A red flag blocks it. Open the full verdict.' : `Short on: ${r.short.map((x) => DIMS[x.dimension]).join(', ')}.`;
  const t = $('#scorecard');
  t.replaceChildren();
  for (const [k, label] of Object.entries(DIMS)) {
    const tr = el('tr');
    tr.append(el('th', label), el('td', String(r.scores[k]), 'score'));
    t.append(tr);
  }
  $('#debrief').hidden = !status?.voice.configured;
}

$('#full').onclick = () => chrome.tabs.create({ url: `${server.base}?session=${session.id}#token=${server.token}` });
$('#debrief').onclick = async () => {
  if (!(await micAllowed())) return;
  $('#debrief').hidden = true;
  $('#debrief-end').hidden = false;
  try {
    debrief = await startDebrief(api, session.id, localStorage.getItem('criti-voice') || 'cedar', {
      line: (who, text, partial) => lineInto($('#debrief-transcript'), who, text, partial),
      error: fail,
      ended: () => { debrief = null; $('#debrief').hidden = false; $('#debrief-end').hidden = true; },
    });
  } catch (err) { fail(err.message); $('#debrief').hidden = false; $('#debrief-end').hidden = true; }
};
$('#debrief-end').onclick = () => debrief?.hangup();

connect();
