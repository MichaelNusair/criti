/**
 * Phase 3: the scorecard, the verdict, and the debrief.
 *
 * Claude grades the whole transcript against the briefing at high effort; the
 * verdict is then computed from the rubric's bar in `rubric.js`. The debrief
 * always carries every suspected bug from the briefing, whether or not the
 * interview reached it — a person who passes still needs to hear about a bug.
 */
import { readPrompt } from './paths.js';
import { DIMENSIONS, LABELS, decide } from './rubric.js';
import { sessionSystem, transcriptText } from './interviewer.js';

const listOf = (properties) => ({
  type: 'array',
  items: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
});
const str = { type: 'string' };

export const GRADE_SCHEMA = {
  type: 'object',
  properties: {
    scores: listOf({ dimension: { type: 'string', enum: DIMENSIONS }, score: { type: 'integer' }, reason: str }),
    red_flags: listOf({ flag: str, evidence: str, cleared: { type: 'boolean' } }),
    missed: listOf({ what: str, where: str }),
    suspected_bugs: listOf({ bug: str, where: str, confidence: { type: 'string', enum: ['high', 'medium', 'low'] } }),
    pr_note: str,
    next_steps: { type: 'array', items: str },
    spoken_summary: str,
    profile: {
      type: 'object',
      properties: { strengths: { type: 'array', items: str }, blind_spots: { type: 'array', items: str }, style: str },
      required: ['strengths', 'blind_spots', 'style'],
      additionalProperties: false,
    },
  },
  required: ['scores', 'red_flags', 'missed', 'suspected_bugs', 'pr_note', 'next_steps', 'spoken_summary', 'profile'],
  additionalProperties: false,
};

const ROLE = `You graded nothing during the interview; now you grade all of it. You are criti's examiner. Below are the persona and rubric the interview followed, the private briefing, and the full transcript (it came through speech recognition, so forgive misheard words).

Fill in:
- scores: one per dimension, 0-4, on the person's understanding as it stands at the END (an answer found after going to look counts in full; a dimension where they pressed hint caps at 3). The reason is one plain line.
- red_flags: per the rubric. cleared only if they corrected it themselves, correctly, after looking.
- missed: what you were probing for that they did not show, each with file:line from the briefing.
- suspected_bugs: EVERY suspected bug and description/diff mismatch in the briefing, whether or not the interview reached it. Empty only if the briefing found none.
- pr_note: separately from the person: is the PR itself fit to merge? A person can understand a PR that should not merge.
- next_steps: what to go read or check before merging, concrete.
- spoken_summary: under 120 words, to be said aloud to them now, dropping the persona: how it went, the one or two things that matter most, and any real bug. Plain speech, no lists, no markdown.
- profile: the updated profile of this person as an explainer and reviewer, merging what was known before with what this interview showed. strengths and blind_spots are short phrases about habits ("skips the rollback story", "precise about data flow"), not about this PR. style is one or two sentences on how they explain.`;

export async function grade(brain, session, profile) {
  const raw = await brain.think({
    system: [
      `${ROLE}\n\n---\n\n# Persona and stages\n\n${readPrompt('persona.md')}\n\n---\n\n# Rubric\n\n${readPrompt('rubric.md')}`,
      sessionSystem(session, profile),
    ],
    prompt: `Your running notes from the interview:\n${JSON.stringify(session.notes || {})}\n\nThe transcript:\n\n${transcriptText(session.transcript)}\n\nGrade it.`,
    schema: GRADE_SCHEMA,
    effort: process.env.CRITI_GRADE_EFFORT || 'high',
    maxTokens: 32000,
  });

  const hinted = session.hinted || [];
  const scores = {};
  const reasons = {};
  for (const d of DIMENSIONS) {
    const row = raw.scores.find((s) => s.dimension === d);
    let s = Number.isInteger(row?.score) ? Math.max(0, Math.min(4, row.score)) : 0;
    if (hinted.includes(d) && s > 3) s = 3;
    scores[d] = s;
    reasons[d] = row?.reason || 'Not reached in the interview.';
  }
  const { verdict, short } = decide(session.riskTier, scores, raw.red_flags);
  return { ...raw, scores, reasons, verdict, short };
}

/** The record, as markdown: what the skill writes to its verdicts directory too. */
export function verdictMarkdown(session, result) {
  const rows = DIMENSIONS.map((d) => `| ${LABELS[d]} | ${result.scores[d]} | ${result.reasons[d]} |`);
  const list = (items, fmt) => (items.length ? items.map(fmt).join('\n') : '- none');
  return `# criti — ${session.target.ref}

- URL: ${session.target.url}
- Head SHA: \`${session.target.headSha}\` — this verdict is for that commit only
- Date: ${new Date(session.finishedAt || Date.now()).toISOString().slice(0, 10)}
- Risk tier: ${session.riskTier}
- Verdict: **${result.verdict}**

| Dimension | Score | Why |
|---|---|---|
${rows.join('\n')}

## Red flags
${list(result.red_flags, (f) => `- ${f.flag}${f.cleared ? ' (cleared)' : ''} — ${f.evidence}`)}

## What you missed
${list(result.missed, (m) => `- ${m.what} — ${m.where}`)}

## Suspected bugs in the PR
${list(result.suspected_bugs, (b) => `- [${b.confidence}] ${b.bug} — ${b.where}`)}

## Is the PR itself fit to merge?
${result.pr_note}

## Before you merge
${list(result.next_steps, (s) => `- ${s}`)}
`;
}
