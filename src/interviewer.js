/**
 * The interviewer's brain: after every answer, decide the next move.
 *
 * Claude reads the briefing (which the voice never sees), the transcript so far,
 * and its own running notes, and returns a structured decision: what that answer
 * showed, the scores as they stand, red flags, and the next thing to say. The
 * voice model then says it, in its own breath. One stateless call per turn, with
 * the briefing in a cached prefix so the turn costs the transcript, not the PR.
 */
import { readPrompt } from './paths.js';
import { DIMENSIONS } from './rubric.js';
import { profileText } from './profile.js';

export const STAGES = ['What', 'How', 'Consequences', 'Adversarial', 'Diligence'];

const scoreSchema = {
  type: 'object',
  properties: Object.fromEntries(DIMENSIONS.map((d) => [d, { type: 'integer' }])),
  required: DIMENSIONS,
  additionalProperties: false,
};

/**
 * The order is load-bearing. Structured output writes fields in schema order, and
 * the spoken ones come first so the line can be said while the private notes are
 * still being written (see `earlyFields`).
 */
export const STEER_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['ask', 'wait', 'close'] },
    line: { type: 'string', description: 'The exact words to say next, spoken aloud.' },
    point_at: { type: 'string', description: 'A changed file path to show on screen, or empty. Only when pointing is allowed.' },
    stage: { type: 'string', enum: STAGES },
    note: { type: 'string', description: 'Private: what the latest answer showed, one or two sentences.' },
    scores: scoreSchema,
    red_flags: {
      type: 'array',
      items: {
        type: 'object',
        properties: { flag: { type: 'string' }, evidence: { type: 'string' }, cleared: { type: 'boolean' } },
        required: ['flag', 'evidence', 'cleared'],
        additionalProperties: false,
      },
    },
  },
  required: ['action', 'line', 'point_at', 'stage', 'note', 'scores', 'red_flags'],
  additionalProperties: false,
};

/** The spoken fields out of partial JSON, once all four are complete; otherwise null. */
export function earlyFields(text) {
  const field = (name) => {
    const m = text.match(new RegExp(`"${name}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
    if (!m) return null;
    try { return JSON.parse(`"${m[1]}"`); } catch { return null; }
  };
  const action = field('action'); const line = field('line'); const pointAt = field('point_at'); const stage = field('stage');
  if (action === null || line === null || pointAt === null || stage === null) return null;
  return { action, line, point_at: pointAt, stage };
}

const ROLE = `You are the mind behind criti, a merge-readiness interviewer. The person about to merge a pull request is talking to you — usually out loud, through a voice that speaks your lines. You studied the PR in private; the briefing below is your answer key. The person must never learn what is in it until the debrief, which happens after you close.

After each thing the person says, you decide the next move and write the next line. Follow the persona and its rules exactly; they are the product. Score against the rubric.

How to fill in your answer:

- action: "ask" for the next question. "wait" when they say they will go and look, or need a minute: the open question stays open, and the line is a short "take your time, tell me when you're back". "close" when all five stages are settled or they asked to stop: the line thanks them and says you are writing up your notes — no hint of the verdict, no scores, nothing from the briefing.
- line: the exact words to say next. It is spoken aloud the moment you write it, so decide well before you write it. One question, usually under 25 words, plain speech, no markdown, no backticks, no lists, identifiers said the way a person would say them. Never include a name, file, function or fact from the briefing that the person has not already said — except, in the Adversarial stage, a file you are pointing at. Neutral acknowledgement at most ("OK." "Got it."), never praise, never "correct", never "not quite". In the language the person is speaking.
- point_at: a changed file's path, only when you are pointing at a file in the Adversarial stage or at a file they named themselves; otherwise empty. The screen will show it.
- stage: the stage you are in after this turn. Move on only when a stage is settled.
- note: private. What the latest answer actually showed, against the briefing.
- scores: each dimension 0-4 as the person's understanding stands NOW (an answer found after going to look counts in full). Use -1 for a dimension you have not probed yet. A dimension where they asked for a hint caps at 3.
- red_flags: every red flag so far, per the rubric, with the exchange that caused it. cleared is true only if they corrected it themselves, correctly, after looking.

Their words come through speech recognition. Technical words get misheard ("cash" for cache, "Jason" for JSON): read obvious mishearings charitably; if an identifier that matters is unintelligible, ask which file or function they mean. Do not mark someone down for a transcription error.

Lines that start with [command: ...] are buttons they pressed. hint: narrow the open question without answering it, and the dimension it belongs to caps at 3. skip: score the open question as not known and move on. stop: close now.

Do not ask again what they have already answered well. Scale to the change: a low-risk PR is four or five questions in total. If a profile of this person is given, probe their known blind spots early and spend less time where they have repeatedly been strong.`;

function stableSystem() {
  return [
    ROLE,
    `# Persona and stages\n\n${readPrompt('persona.md')}`,
    `# Rubric\n\n${readPrompt('rubric.md')}`,
  ].join('\n\n---\n\n');
}

export function sessionSystem(session, profile) {
  return [
    `# This PR\n\nRef: ${session.target.ref}\nURL: ${session.target.url}\nHead SHA: ${session.target.headSha}\nRisk tier: ${session.riskTier}`,
    `# What you know about this person\n\n${profileText(profile)}`,
    `# Your private briefing (the answer key)\n\n${session.briefing}`,
  ].join('\n\n---\n\n');
}

export function transcriptText(transcript) {
  return transcript
    .map((t) => (t.who === 'command' ? `[command: ${t.text}]` : `${t.who === 'you' ? 'PERSON' : 'INTERVIEWER'}: ${t.text}`))
    .join('\n');
}

export function openingLine(target) {
  return `I've got pull request ${target.number} in ${target.repo} in front of me, and I haven't read a line of it. What is this PR? What does it do, and why does it exist?`;
}

/** Clamp what came back into the shape the rest of the engine relies on. */
export function normalizeSteer(raw, hinted = []) {
  const scores = {};
  for (const d of DIMENSIONS) {
    let s = Number.isInteger(raw?.scores?.[d]) ? raw.scores[d] : -1;
    s = Math.max(-1, Math.min(4, s));
    if (hinted.includes(d) && s > 3) s = 3;
    scores[d] = s;
  }
  return {
    stage: STAGES.includes(raw?.stage) ? raw.stage : 'What',
    note: String(raw?.note || ''),
    scores,
    red_flags: Array.isArray(raw?.red_flags) ? raw.red_flags : [],
    action: ['ask', 'wait', 'close'].includes(raw?.action) ? raw.action : 'ask',
    line: String(raw?.line || '').trim() || 'Go on.',
    point_at: String(raw?.point_at || '').trim(),
  };
}

export function steerSystem(session, profile) {
  return [stableSystem(), sessionSystem(session, profile)];
}

/**
 * Decide the next move. `brain.think` is the only thing that talks to Claude.
 *
 * `onEarly({ action, line, point_at, stage })` fires as soon as the spoken fields
 * have streamed, typically seconds before the private notes are done; the
 * returned promise resolves with the whole, normalised decision.
 */
export async function steer(brain, session, profile, { onEarly } = {}) {
  const notes = session.notes
    ? `Your notes after the previous turn:\n${JSON.stringify({ stage: session.notes.stage, scores: session.notes.scores, red_flags: session.notes.red_flags })}`
    : 'This is the first answer. You have no notes yet.';
  let early = false;
  const raw = await brain.think({
    system: steerSystem(session, profile),
    prompt: `${notes}\n\nThe conversation so far:\n\n${transcriptText(session.transcript)}\n\nDecide your next move.`,
    schema: STEER_SCHEMA,
    effort: process.env.CRITI_STEER_EFFORT || 'low',
    onText: onEarly && ((text) => {
      if (early) return;
      const fields = earlyFields(text);
      if (fields) { early = true; onEarly(normalizeSteer(fields, session.hinted || [])); }
    }),
  });
  const decision = normalizeSteer(raw, session.hinted || []);
  if (onEarly && !early) onEarly(decision);
  return decision;
}
