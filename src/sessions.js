/**
 * One interview, from study to verdict, and where it is kept.
 *
 *   studying → ready → interviewing → grading → done        (or failed)
 *
 * Each session is a JSON file in `$CRITI_HOME/sessions/`, mode 600: it holds the
 * briefing, which is the answer key. The verdict is also written as markdown to
 * `$CRITI_HOME/verdicts/`, tied to the head SHA. Nothing is posted anywhere.
 *
 * Front ends (the web page, the extension) talk to this through server.js and
 * see `publicView()`, which leaves out the briefing and the scores until the
 * verdict is in.
 */
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { critiHome } from './paths.js';
import { resolveTarget, findCheckout } from './target.js';
import { study as runStudy } from './study.js';
import { steer, steerSystem, openingLine, STAGES } from './interviewer.js';
import { grade, verdictMarkdown } from './grader.js';
import { loadProfile, saveProfile, clearProfile, updatedProfile } from './profile.js';
import { DIMENSIONS } from './rubric.js';

export class SessionError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const STAGE_DIMENSION = Object.fromEntries(STAGES.map((s, i) => [s, DIMENSIONS[i]]));

/**
 * One person's sessions. `home()` is where they are kept; a server with several
 * accounts makes one engine per account, each with its own home, study and
 * resolver (so each reads GitHub as that person).
 */
export function createEngine({ brain, study = runStudy, resolve = resolveTarget, checkoutFor = findCheckout, home = critiHome } = {}) {
  const sessions = new Map();
  const dir = () => join(home(), 'sessions');

  async function persist(s) {
    await mkdir(dir(), { recursive: true, mode: 0o700 });
    await writeFile(join(dir(), `${s.id}.json`), JSON.stringify(s, null, 2), { mode: 0o600 });
  }

  async function get(id) {
    if (!/^[a-z0-9]{12}$/.test(String(id))) throw new SessionError('No such session.', 404);
    if (sessions.has(id)) return sessions.get(id);
    try {
      const s = JSON.parse(await readFile(join(dir(), `${id}.json`), 'utf8'));
      // A study or grading that was running when the server stopped will not finish.
      if (s.status === 'studying' || s.status === 'grading') {
        s.status = 'failed';
        s.error = 'criti was restarted while this was running. Start it again.';
      }
      sessions.set(id, s);
      return s;
    } catch {
      throw new SessionError('No such session.', 404);
    }
  }

  function say(s, text, planned = true) {
    s.transcript.push({ who: 'interviewer', text, planned, at: Date.now() });
  }

  async function create(input) {
    const target = await resolve(input);
    const s = {
      id: randomBytes(9).toString('base64url').toLowerCase().replace(/[^a-z0-9]/g, '').padEnd(12, '0').slice(0, 12),
      createdAt: Date.now(),
      status: 'studying',
      target,
      checkout: await checkoutFor(target.repo),
      reads: 0,
      briefing: null,
      riskTier: null,
      transcript: [],
      notes: null,
      hinted: [],
      seq: 0,
      result: null,
    };
    sessions.set(s.id, s);
    await persist(s);

    study(target, { checkout: s.checkout, onProgress: ({ reads }) => { s.reads = reads; } })
      .then(async ({ briefing, riskTier }) => {
        Object.assign(s, { briefing, riskTier, status: 'ready' });
        await persist(s);
      })
      .catch(async (err) => {
        Object.assign(s, { status: 'failed', error: err.message });
        await persist(s);
      });
    return s;
  }

  async function open(id) {
    const s = await get(id);
    if (s.status === 'interviewing') {
      const last = [...s.transcript].reverse().find((t) => t.who === 'interviewer');
      return { action: 'ask', line: last?.text || openingLine(s.target), stage: s.notes?.stage || 'What', point_at: '', seq: s.seq };
    }
    if (s.status !== 'ready') throw new SessionError(`This session is ${s.status}, not ready to interview.`, 409);
    s.status = 'interviewing';
    const line = openingLine(s.target);
    say(s, line);
    await persist(s);
    // While they think about the first answer, write the cached prefix, so the
    // first real turn does not pay for it.
    loadProfile(home()).then((p) => brain.warm?.(steerSystem(s, p)));
    return { action: 'ask', line, stage: 'What', point_at: '', seq: s.seq };
  }

  /**
   * Steer after the transcript has grown, and answer as soon as the line is known.
   *
   * The reply goes out when the spoken fields have streamed; Claude's private notes
   * (scores, red flags) finish behind it. The next turn waits for those notes, so
   * every decision is made with the previous one's. A decision overtaken by a newer
   * answer is dropped unsaid.
   */
  const tails = new Map();   // session id → the previous turn's unfinished notes

  async function next(s, seq) {
    await tails.get(s.id);
    const profile = await loadProfile(home());
    return new Promise((resolvePromise, reject) => {
      let answered = false;
      const tail = steer(brain, s, profile, {
        onEarly: (d) => {
          answered = true;
          if (seq !== s.seq) { resolvePromise({ stale: true, seq }); return; }
          say(s, d.line);
          resolvePromise({ action: d.action, line: d.line, stage: d.stage, point_at: d.point_at, seq });
        },
      }).then(async (decision) => {
        s.notes = decision;
        await persist(s);
      }).catch((err) => {
        if (!answered) reject(err);
        else console.error('criti: notes for a turn were lost:', err.message);
      });
      tails.set(s.id, tail);
    });
  }

  async function answer(id, text) {
    const s = await get(id);
    if (s.status !== 'interviewing') throw new SessionError('The interview is not running.', 409);
    const said = String(text || '').trim().slice(0, 8000);
    if (!said) throw new SessionError('Nothing was said.');
    s.transcript.push({ who: 'you', text: said, at: Date.now() });
    s.seq += 1;
    return next(s, s.seq);
  }

  async function command(id, cmd) {
    const s = await get(id);
    if (s.status !== 'interviewing') throw new SessionError('The interview is not running.', 409);
    if (!['hint', 'skip', 'stop', 'look', 'back'].includes(cmd)) throw new SessionError(`Unknown command: ${cmd}`);
    if (cmd === 'hint') {
      const dim = STAGE_DIMENSION[s.notes?.stage || 'What'];
      if (dim && !s.hinted.includes(dim)) s.hinted.push(dim);
    }
    const words = { look: "look (they are going to check something; hold the question open)", back: 'back (they have finished looking; ask them what they found)' };
    s.transcript.push({ who: 'command', text: words[cmd] || cmd, at: Date.now() });
    s.seq += 1;
    return next(s, s.seq);
  }

  /** What the voice actually said, replacing the line it was asked to say. */
  async function spoke(id, text) {
    const s = await get(id);
    const actual = String(text || '').trim().slice(0, 4000);
    if (!actual) return;
    const last = [...s.transcript].reverse().find((t) => t.who === 'interviewer' && t.planned);
    if (last) Object.assign(last, { text: actual, planned: false });
    else say(s, actual, false);
    await persist(s);
  }

  async function finish(id) {
    const s = await get(id);
    if (s.status === 'done') return s;
    if (s.status !== 'interviewing') throw new SessionError(`This session is ${s.status}; there is nothing to grade.`, 409);
    if (!s.transcript.some((t) => t.who === 'you')) throw new SessionError('You have not answered anything yet.', 409);
    await tails.get(s.id);
    s.status = 'grading';
    await persist(s);
    try {
      const profile = await loadProfile(home());
      const result = await grade(brain, s, profile);
      s.result = result;
      s.finishedAt = Date.now();
      s.status = 'done';
      const date = new Date(s.finishedAt).toISOString().slice(0, 10);
      const vdir = join(home(), 'verdicts');
      await mkdir(vdir, { recursive: true, mode: 0o700 });
      s.verdictPath = join(vdir, `${s.target.repo.replace('/', '-')}-${s.target.number}-${date}.md`);
      await writeFile(s.verdictPath, verdictMarkdown(s, result), { mode: 0o600 });
      await saveProfile(updatedProfile(profile, {
        learned: result.profile,
        entry: { date, ref: s.target.ref, sha: s.target.headSha, tier: s.riskTier, verdict: result.verdict, scores: result.scores },
      }), home());
      await persist(s);
      return s;
    } catch (err) {
      s.status = 'interviewing';
      await persist(s);
      throw new SessionError(`Grading failed: ${err.message}`, 502);
    }
  }

  async function list() {
    let files = [];
    try { files = (await readdir(dir())).filter((f) => f.endsWith('.json')); } catch { return []; }
    const all = await Promise.all(files.map((f) => get(f.slice(0, -5)).catch(() => null)));
    return all.filter(Boolean).sort((a, b) => b.createdAt - a.createdAt).slice(0, 20).map(publicView);
  }

  return {
    create, get, open, answer, command, spoke, finish, list,
    profile: () => loadProfile(home()),
    clearProfile: () => clearProfile(home()),
  };
}

/** What a front end may see. The briefing and scores stay private until the verdict. */
export function publicView(s) {
  const done = s.status === 'done';
  return {
    id: s.id,
    status: s.status,
    error: s.error || null,
    target: s.target,
    localCheckout: Boolean(s.checkout),
    reads: s.reads,
    riskTier: done ? s.riskTier : null,
    stage: s.notes?.stage || (s.status === 'interviewing' ? 'What' : null),
    transcript: s.transcript.filter((t) => t.who !== 'command').map(({ who, text }) => ({ who, text })),
    result: done ? s.result : null,
    verdictPath: done ? s.verdictPath : null,
    createdAt: s.createdAt,
  };
}
