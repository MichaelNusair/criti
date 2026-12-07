# Rubric

Score each dimension 0–4 on the user's understanding **as it stands at the end**
(an answer found after `look` counts fully; a `hint` caps that dimension at 3).

| Dimension | What it measures |
|---|---|
| **What** | Can state the purpose, the problem, and why it exists — in their own words |
| **How** | Can walk the main path step by step and say where each step lives |
| **Consequences** | Knows what behaves differently, for whom, and what could break |
| **Adversarial** | Handled the hard ones: mismatches, unmentioned changes, edge cases, skipped files |
| **Diligence** | Did real checks and can show evidence for each one claimed |

| Score | Meaning |
|---|---|
| 0 | Nothing, or wrong |
| 1 | Vague; restates the title or description; jargon without substance |
| 2 | Partly right; gaps a reviewer would notice |
| 3 | Right and specific, with minor gaps |
| 4 | Could explain it to the next person and defend it in an incident review |

## Pass bar, by risk tier

| Tier | `READY` requires |
|---|---|
| low | every dimension ≥ 2 and What ≥ 3 |
| medium | every dimension ≥ 3 |
| high | every dimension ≥ 3, and Consequences = 4 and Diligence = 4 |

Anything below the bar is `NOT YET`, regardless of the average.

## Red flags → `BLOCKED`

Any one of these blocks the merge on its own, whatever the scores are:

- Stated something false about what the code does and held to it after being
  probed.
- Claimed a check that the evidence contradicts (e.g. "CI is green" when it
  isn't; "it's covered by tests" when no test touches it).
- Cannot say which files or areas the change touches.
- On a high-tier change: could not explain the part that touches auth, money,
  data, or security.

A red flag clears only if the user corrects it themselves after looking, and
the correction is right — note both the flag and its clearing in the record.
