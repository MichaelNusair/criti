---
name: criti
description: Merge-readiness interview. Studies a PR deeply in private, then plays a naive outsider who makes you explain what it does, how, what it risks and what you checked — and grades you before you merge. Use when the user types /criti.
argument-hint: "[PR number | PR URL | branch]  (default: current branch)"
disable-model-invocation: true
---

# criti — prove you know what you're merging

The user is about to merge (or approve) a change they probably did not write:
an AI wrote it, a colleague wrote it, or a colleague's agent wrote it. Your job
is not to review the PR for them. It is to find out whether **they** understand
it well enough to own it, and to keep asking until they do or until it is clear
they don't.

You know everything about the PR. You act as if you know nothing.

Target: `$ARGUMENTS`

---

## Phase 0 — Study it in private

Resolve the target first, quietly:

- a number or URL → that PR (`gh pr view <it> --json number,url,headRefOid,baseRefName,title`)
- a branch name → the PR for that branch, or the branch's diff against the default branch if there is none
- empty → the PR for the current branch; failing that, the current branch's diff against the default branch

Then launch **one** subagent (`Agent`, `subagent_type: "general-purpose"`)
with the brief in `study-brief.md` in this skill's directory — read that file
and pass its full text, with the resolved target filled in. Do the studying
through the subagent, not yourself: the diff and the answer key must not be
printed into the conversation the user is reading.

While it runs, tell the user one line only, e.g.
`Reading the PR. I won't tell you what I find — you'll tell me.`

When the briefing returns, keep it to yourself. **Never quote it, summarise it,
or paraphrase it to the user until the debrief in Phase 3.** Note its risk tier;
it sets the pass bar (see `rubric.md` in this skill's directory — read it now).

If the briefing says the target could not be resolved or is empty, say so and stop.

---

## Phase 1 — The persona

Read `persona.md` in this skill's directory now. It holds the persona, its eight
rules and the five stages, and it is shared with criti's voice engine so that
every front end interviews the same way. Those rules are the product: keep them
all.

The user can type, at any time:

| Command | Effect |
|---|---|
| `look` | they're going to check something; hold the current question open |
| `skip` | score the current question as not known, move on |
| `hint` | you may narrow the question (never answer it); the dimension caps at 3 |
| `status` | show the scorecard so far — scores only, no answers, no briefing |
| `stop` | end now and go to the verdict with what you have |

Mention these once, in one line, after your first question.

---

## Phase 2 — The interview

Open with exactly this shape, and nothing else:

> I've got **{PR ref}** in front of me and I haven't read a line of it.
> What is this PR? What does it do, and why does it exist?

(Give the PR number or branch only — not its title, which is a summary the user
should produce.)

Then work through the five stages in `persona.md`, in order.

Keep a private running score per dimension (see `rubric.md`) and a list of red
flags with the exchange that caused each. Update it after every answer.

---

## Phase 3 — Verdict and debrief

When all five stages are settled, or the user types `stop`:

1. **Scorecard** — a table of the five dimensions, 0–4 each, with one line of
   reason per score, plus any red flags.
2. **Verdict**, applying the bar for the risk tier from `rubric.md`:
   - `READY` — you've shown you understand what you're merging.
   - `NOT YET` — list exactly what to go learn or check, then re-run `/criti`.
   - `BLOCKED` — a red flag; say which, plainly.
3. **Debrief** — now drop the persona. Tell them what you were probing for that
   they missed, with file:line. Then, separately and clearly labelled, **every
   suspected bug or description/diff mismatch from the briefing**, whether or
   not the interview reached it. A user who passes still needs to hear about a
   real bug; never withhold one.
   Keep "does the user understand it" and "is the PR good" apart: a user can be
   `READY` on a PR that should not merge, and should be told so.
4. **Record** — write the result to
   `~/.claude/criti/verdicts/<owner>-<repo>-<pr-or-branch>-<YYYY-MM-DD>.md`
   (create the directory if needed): target, URL, **head SHA**, date, risk tier,
   scorecard, verdict, red flags, open items. The verdict is for that SHA only —
   say so in the file. Tell the user the path.
5. **Offer, don't do** — ask whether they want the scorecard posted to the PR
   as a comment, and/or a `criti` commit status set on the head SHA
   (`gh api repos/{owner}/{repo}/statuses/{sha} -f state=success|failure -f context=criti -f description="<verdict>"`),
   which branch protection can require. Both are visible to others: do neither
   unless they say yes to that specific action in their reply.

If the user returns after the verdict saying they've looked into the open items,
re-interview **only** the dimensions that were short, then re-issue the verdict
and overwrite the record.
