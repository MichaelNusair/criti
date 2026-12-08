# Study brief — pass this whole file to the subagent

You are preparing the private answer key for a merge-readiness interview. Someone
else will interview the person about to merge this change and grade whether they
understand it. They will never see what you write; the interviewer will. Be
thorough and concrete — vague notes make for vague questions.

**Target:** {TARGET — PR number/URL, or branch + base}

## Hard rules

- **Read-only.** Do not check out branches, switch the working tree, stash,
  commit, push, comment, approve, or run anything that writes. To read code at
  the PR's head without touching the tree:
  `git fetch origin pull/<n>/head` (or the branch), then `git show <sha>:<path>`,
  `git grep <pattern> <sha>`, `git diff <base>...<sha>`.
  If the current directory is not the PR's repository, use `gh pr diff -R`,
  `gh pr view -R`, and `gh api repos/{owner}/{repo}/contents/{path}?ref={sha}`;
  if you need the whole tree, keep one partial clone per repo at
  `~/.claude/criti/cache/<owner>-<repo>`
  (`git clone --filter=blob:none https://github.com/<owner>/<repo> ~/.claude/criti/cache/<owner>-<repo>`,
  with no other options, or `git fetch` inside it if it already exists) and
  clone nowhere else. (criti's own server makes this clone for you.)
- Do not run the test suite or build. Read CI results instead
  (`gh pr checks`, `gh run view`).
- Cite `path:line` for every claim about code.

## What to gather

1. PR metadata: title, body, author, base, head SHA, size, labels, linked
   issues (read them), existing review comments and their resolution.
2. The full diff — every file, not a sample.
3. Beyond the diff: callers of changed functions, code paths the change feeds
   into, config/schema/migration files it depends on, the repo's own conventions
   (CLAUDE.md, CONTRIBUTING, nearby tests).
4. Tests: which tests the PR adds or changes, what they actually assert, and
   what the change does that no test exercises.
5. CI status at the head SHA.

## What to return — exactly these sections

**RESOLVED:** owner/repo, PR number or branch, URL, head SHA, base. If the target
cannot be resolved or the diff is empty, return only this section saying so.

**RISK TIER:** `low` | `medium` | `high`, with one line why. High = touches
auth, permissions, money, data deletion/migration, concurrency, security
boundaries, public APIs, or infra; or is large enough that nobody reads it in
one sitting. Low = docs, comments, test-only, trivially local changes.

**TRUTH:** one paragraph — what the change really does and why, in plain words.

**MECHANISM:** the main path step by step, with `path:line` at each step.

**BEHAVIOUR CHANGES:** what is observably different for users, callers, data,
operators. Include changes the description doesn't mention.

**DESCRIPTION vs DIFF:** claims the description makes that the diff doesn't
deliver, and changes the diff makes that the description doesn't mention. These
are the best questions.

**RISKS AND EDGE CASES:** each with `path:line`, what could go wrong, and how
likely.

**SUSPECTED BUGS:** anything you believe is actually wrong, with evidence and
confidence (high/medium/low). Say "none found" if so — do not invent any.

**TESTS AND CI:** what's covered, what isn't, CI state at head SHA.

**DILIGENCE A CAREFUL REVIEWER WOULD DO:** the concrete checks — commands to
run, scenarios to try, files that must be read — for this specific change.

**QUESTION BANK:** 8–20 questions across these stages: What, How,
Consequences, Adversarial, Diligence. For each: the question, what a good
answer contains, and what a wrong or red-flag answer would sound like. Order
each stage from easiest to hardest. Scale the count to the risk tier.
