# criti

Explain the PR out loud before you merge it.

criti is a self-check for the person about to merge a change they didn't write:
an AI wrote it, a colleague wrote it, or a colleague's agent wrote it. It reads
the pull request deeply — the whole diff, the code around it, linked issues,
review comments, tests, CI — and keeps all of it to itself. Then it plays a
sharp new teammate who knows nothing, and asks you:

> I've got pull request 123 in front of me and I haven't read a line of it.
> What is this PR? What does it do, and why does it exist?

You answer out loud, the way you would on a call. It escalates through five
stages: **What**, **How**, **Consequences**, **Adversarial** (the gaps between
description and diff, the files you skipped, the edge cases) and **Diligence**
(what you actually checked, with evidence). Then it scores you and gives a
verdict: `READY`, `NOT YET`, or `BLOCKED`. Only after the verdict does it tell you
what it was probing for, and every suspected bug it found. After that you can
talk it over with it: it now knows everything, and you can argue.

It never confirms or corrects you mid-interview, so you can't steer by its
reactions. "I don't know" is a good answer: say "let me look", go read the code,
come back. The point is to understand the change by the time you merge it.

It's yours. It runs on your machine with your own Claude and voice credentials,
and nothing is posted anywhere. If you'd rather not run it, **criti cloud** at
https://criti.strikelabs.tech is the same engine, hosted: sign in with GitHub
(a read-only GitHub App) and paste a PR link. It's an invite-only beta for now.

## Three ways in, one engine

| Front end | What it is |
|---|---|
| **Web page** | `criti serve`, then open the link it prints. Voice, or typing. Or sign in at criti cloud. |
| **Chrome extension** | A side panel on GitHub PR pages, connected to criti cloud or to your own server. When criti asks "what's going on in this file?", the diff scrolls to it. |
| **Claude Code skill** | `/criti` in a terminal, in text. Same persona, rubric and study brief. |

The engine also learns how you explain. After each interview it notes your
strengths and blind spots ("skips the rollback story") in a profile it reads
next time, so it probes your blind spots sooner. The profile is a file on your
machine; the page shows it and can delete it.

## How it works

```
study    Claude Code, read-only, builds the private answer key (the briefing)
  ↓
talk     you ⇄ realtime voice  ── after each answer ──>  Claude reads the transcript
                ↑                                          against the briefing and
                └──────────── the next line ───────────────  picks the next question
  ↓
grade    Claude scores the transcript; the rubric's pass bar decides the verdict
  ↓
debrief  the voice, now given everything, talks it over with you
```

The split matters: the realtime voice model is fast and sounds human, but in
the interview it never sees the briefing. It only says the line Claude chose, so
it has nothing to leak and no way to confirm a wrong answer. The study runs
with read-only tools: it can read files and run a fixed list of read-only `git`
and `gh` subcommands, and anything else is refused without a prompt.

## Install

Needs Node 20+, [Claude Code](https://claude.com/claude-code) (for the study),
and the GitHub CLI `gh`, logged in.

```bash
npm install
./install.sh                 # optional: also install the /criti skill
```

Credentials, from the environment:

| For | Set |
|---|---|
| Claude (the brain) | Nothing: by default it runs through Claude Code's own login, like the study. Or `ANTHROPIC_API_KEY` (or `CRITI_BRAIN=anthropic` with an `ant auth login` profile) for the API directly, a little faster per turn, or `CLAUDE_CODE_USE_BEDROCK=1` with AWS credentials |
| The voice | `OPENAI_API_KEY`, or `AZURE_REALTIME_ENDPOINT`, `AZURE_REALTIME_KEY`, `AZURE_REALTIME_DEPLOYMENT` |

To set them once for every run, put them in `~/.criti/env`, one `NAME=value`
per line (keep it `chmod 600`). Variables already set in the environment win.

Without a voice key, criti interviews you in text.

## Use

```bash
cd ~/code                    # a directory holding your checkouts, or one checkout
node bin/criti.js serve      # prints a link with a token in it; open it
```

Give it a PR link, `owner/repo#123`, or a number. If a checkout of that repo is
in the directory you started it in (or one level down, or in `CRITI_REPOS`), the
study reads the real code there without touching your working tree.

During the interview: **Let me look**, **I'm back**, **Hint** (narrows the
question, never answers it; caps that dimension at 3), **Skip**, **Status**
(scores so far) and **Stop and grade me**. In voice you can just say them.

Verdicts are saved to `~/.criti/verdicts/`, tied to the PR's head SHA.

### The Chrome extension

```bash
npm run build:extension      # → dist/extension
```

In Chrome: `chrome://extensions` → Developer mode → Load unpacked →
`dist/extension`. Open the panel from the toolbar, then either press **Sign in
with GitHub** to use criti cloud, or open **Use your own server** and paste the
link `criti serve` printed. The first time you talk, Chrome asks for the microphone
in a tab, because side panels can't ask themselves.

To publish it to the Chrome Web Store, see
[docs/chrome-web-store.md](docs/chrome-web-store.md).

### The Claude Code skill

`/criti`, `/criti 123`, or `/criti <PR URL>` in any repository. During the
interview: `look`, `skip`, `hint`, `status`, `stop`. Verdicts go to
`~/.claude/criti/verdicts/`.

## Configuration

| Variable | Default | |
|---|---|---|
| `CRITI_HOME` | `~/.criti` | sessions, verdicts, your profile, the token |
| `CRITI_PORT`, `CRITI_HOST` | `8787`, `127.0.0.1` | where it listens |
| `CRITI_PUBLIC_URL` | | the address to print, if you reach it through a proxy |
| `CRITI_REPOS` | | colon-separated directories holding checkouts |
| `CRITI_MODEL` | `claude-opus-5-5` | the brain's model |
| `CRITI_VOICE_MODEL`, `CRITI_VOICE` | `gpt-realtime`, `cedar` | the voice |
| `CRITI_VOICE_MINUTES`, `CRITI_VOICE_DAILY` | `30`, `30` | the line closes after this; voice sessions per day |

A voice interview costs roughly what the realtime model charges per minute of
audio (around 7¢ a minute on `gpt-realtime`), plus a few cents of Claude per
turn. The study is one Claude Code run.

## Hosting criti for several people

The engine does not assume one person on one machine; criti cloud is this code
behind a thin multi-account layer. The seams it uses:

- `createEngine({ home, resolve, study, checkoutFor })`: one engine per account,
  each with its own home (sessions, verdicts, profile), its own way of resolving a
  PR (`resolveTarget(input, { gh })` with that person's GitHub token), and its own
  study runner.
- `study(target, { bin, binArgs, env, cacheDir })`: run Claude Code through a
  launcher (a sandbox), with an environment you choose instead of the server's,
  and a clone cache per account.
- `createApp({ authenticate, auth })`: `authenticate(req)` returns
  `{ engine, account, mint, limits, hidePaths }` for a signed-in caller, or null;
  `auth: { kind: 'github', signIn: '/auth/…' }` is what `/api/health` tells the
  page, which then shows a sign-in link instead of asking for a token.
- `voiceBudget(limit)`: a daily voice allowance per account, passed to `mintVoice`.

The study is untrusted input on a shared server too: run it as a separate user,
with only that account's cache and token visible, and with no route to your
cloud's metadata service.

## Files

- `skills/criti/` — the prompts, shared by every front end: `persona.md` (the
  persona, its rules, the stages), `rubric.md`, `study-brief.md`, and `SKILL.md`
  for the Claude Code skill
- `src/` — the engine: `study.js`, `interviewer.js`, `grader.js`, `voice.js`,
  `profile.js`, `sessions.js`, `server.js`
- `web/` — the page; `web/client.js` is the interview loop, shared with the extension
- `extension/` — the Chrome side panel
