# criti

A merge-readiness interview for PRs you didn't write.

`/criti` reads a pull request deeply — the whole diff, the code around it, linked
issues, existing review comments, tests, CI — and keeps all of it to itself. Then
it plays a sharp newcomer who knows nothing, and asks you:

> I've got **#123** in front of me and I haven't read a line of it.
> What is this PR? What does it do, and why does it exist?

It escalates through five stages — **What**, **How**, **Consequences**,
**Adversarial** (the gaps between description and diff, the files you skipped,
the edge cases), and **Diligence** (what you actually checked, with evidence) —
then scores you and gives a verdict: `READY`, `NOT YET`, or `BLOCKED`. Only after
the verdict does it tell you what it was probing for, and every suspected bug it
found.

It never confirms or corrects you mid-interview, so you can't steer by its
reactions. "I don't know" is a good answer: type `look`, go read the code, come
back. The point is to understand the change by the time you merge it, not on
the first try.

## Install

It's a [Claude Code](https://claude.com/claude-code) skill.

```bash
./install.sh          # symlinks skills/criti into ~/.claude/skills/criti
```

## Use

In any repository:

```
/criti                # the current branch's PR (or its diff against the default branch)
/criti 123            # PR #123 in this repo
/criti https://github.com/owner/repo/pull/123
```

During the interview: `look`, `skip`, `hint`, `status`, `stop`.

Verdicts are saved to `~/.claude/criti/verdicts/`, tied to the PR's head SHA.
At the end criti offers to post the scorecard on the PR, or set a `criti` commit
status that branch protection can require. It does neither unless you say yes.

## Files

- `skills/criti/SKILL.md` — the process and the interviewer's rules
- `skills/criti/study-brief.md` — what the private study subagent gathers
- `skills/criti/rubric.md` — the scoring dimensions, pass bars by risk tier, red flags
