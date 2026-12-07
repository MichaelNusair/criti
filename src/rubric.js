/**
 * The pass bar from `skills/criti/rubric.md`, as code.
 *
 * Claude scores the dimensions and names the red flags; the verdict is then
 * arithmetic, and arithmetic is not something to leave to a language model.
 * If you change the bar, change rubric.md with it.
 */
export const DIMENSIONS = ['what', 'how', 'consequences', 'adversarial', 'diligence'];

export const LABELS = {
  what: 'What', how: 'How', consequences: 'Consequences', adversarial: 'Adversarial', diligence: 'Diligence',
};

/** What each tier requires, as [dimension, minimum] pairs on top of a floor for all. */
const BARS = {
  low: { floor: 2, extra: { what: 3 } },
  medium: { floor: 3, extra: {} },
  high: { floor: 3, extra: { consequences: 4, diligence: 4 } },
};

/**
 * `scores` is `{ what: 0-4, ... }`; `redFlags` is `[{ flag, cleared }]`.
 * Returns `{ verdict, short }`, where `short` lists each dimension below the bar.
 */
export function decide(tier, scores, redFlags = []) {
  const bar = BARS[tier] || BARS.medium;
  if (redFlags.some((f) => !f.cleared)) return { verdict: 'BLOCKED', short: [] };
  const short = [];
  for (const dim of DIMENSIONS) {
    const need = bar.extra[dim] ?? bar.floor;
    const got = Number.isInteger(scores?.[dim]) ? scores[dim] : 0;
    if (got < need) short.push({ dimension: dim, got, need });
  }
  return { verdict: short.length ? 'NOT YET' : 'READY', short };
}
