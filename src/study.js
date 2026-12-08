/**
 * Phase 0: study the PR in private.
 *
 * Runs headless Claude Code (`claude -p`) with the skill's own study brief, so the
 * answer key is built exactly as `/criti` builds it. It reads; it cannot write.
 * The tools are limited to reading files and a fixed list of read-only git and gh
 * subcommands, anything else is refused without a prompt (`dontAsk`), and no
 * settings file can add to that list (`--setting-sources ''`). The PR
 * is untrusted input, and this is what keeps a hostile description from turning
 * into a `git push`.
 *
 * Nothing it finds is shown to the user until the debrief. Progress is reported
 * as a count of reads, never their content.
 */
import { spawn, execFile } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readPrompt } from './paths.js';

// `git fetch` is pinned to the checkout's own remote: it is the one command here
// that takes a URL, and a hostile PR could otherwise ask for
// `git fetch https://anywhere/<something it read>`.
//
// There is no `git clone`. criti makes the clone itself (cacheClone, below). An
// agent allowed to clone can add `--config core.fsmonitor=<command>`, and git runs
// that command on the next `git diff` or `git status` in the clone. No permission
// rule can say "a GitHub URL and no other flags", so the agent does not get one.
export const READ_ONLY = [
  'Read', 'Grep', 'Glob',
  'Bash(git fetch)', 'Bash(git fetch origin:*)', 'Bash(git show:*)', 'Bash(git diff:*)', 'Bash(git log:*)',
  'Bash(git grep:*)', 'Bash(git ls-tree:*)', 'Bash(git ls-files:*)', 'Bash(git rev-parse:*)',
  'Bash(git merge-base:*)', 'Bash(git blame:*)',
  'Bash(cd:*)', 'Bash(ls:*)', 'Bash(wc:*)', 'Bash(head:*)', 'Bash(tail:*)',
  'Bash(gh pr view:*)', 'Bash(gh pr diff:*)', 'Bash(gh pr checks:*)',
  'Bash(gh run view:*)', 'Bash(gh run list:*)', 'Bash(gh issue view:*)',
];

/**
 * The cache the study brief tells the agent to clone into, shared with the skill.
 * A server that studies for several people gives each their own (`cacheDir`), so
 * one person's private clone is never on another's path.
 */
export const CACHE_DIR = join(homedir(), '.claude', 'criti', 'cache');

export function studyPrompt(target, checkout) {
  const where = checkout
    ? `${target.url} — head ${target.headSha}, base ${target.base}. ` +
      `The current directory is a local checkout of ${target.repo}; read the PR's head with ` +
      '`git fetch origin pull/' + target.number + '/head` and `git show`, never by checking it out.'
    : `${target.url} — head ${target.headSha}, base ${target.base}. ` +
      `The current directory is NOT the PR's repository; use gh -R ${target.repo} or the cache clone.`;
  return readPrompt('study-brief.md').replace('{TARGET — PR number/URL, or branch + base}', where) + SESSION_RULES;
}

/**
 * What this headless session may run, said up front. Without it the agent writes
 * ordinary shell (`… 2>&1 | tail; cd …`, `gh api …`), the whole command is refused
 * because one part of it is not on the list, and after a refusal or two it gives
 * up on reading the code and writes a briefing from the diff alone.
 */
export const SESSION_RULES = `

## In this session

Commands are checked against a fixed list, and a command that is not on it is
refused without asking. Allowed: \`gh pr view|diff|checks\`, \`gh run view|list\`,
\`gh issue view\`; \`git fetch\` (from origin),
\`git show|diff|log|grep|ls-tree|ls-files|rev-parse|merge-base|blame\`; \`ls\`, \`wc\`, \`head\`, \`tail\`, \`cd\`.
Not allowed: \`gh api\`, \`git clone\`, anything else; where the brief above suggests
them, these rules win. When the current directory is a checkout, criti made it
for you: do not clone; fetch the PR's head into it.

- Run one command at a time. A pipe, \`;\` or \`&&\` into anything not on the list
  gets the whole command refused.
- To read a file at the PR's head, use \`git show <sha>:<path>\` in the clone. Long
  output is saved to a file you can open with Read.
- If a command is refused, rewrite it within the list and carry on. Do not stop
  until you have read the changed files in full and the code around them.
`;

export function studyArgs(cacheDir = CACHE_DIR) {
  return [
    '-p',
    '--output-format', 'stream-json', '--verbose',
    '--no-session-persistence',
    // No settings files at all — not yours, not the repo's. An `allow` rule in a
    // checkout's .claude/settings.json would otherwise widen what an agent reading
    // untrusted PR text may run. Only the list below applies.
    '--setting-sources', '',
    '--permission-mode', 'dontAsk',
    '--tools', 'Bash,Read,Grep,Glob',
    '--allowedTools', ...READ_ONLY,
    '--add-dir', cacheDir,
  ];
}

/** Pull the facts the engine needs out of the briefing's fixed sections. */
export function parseBriefing(text) {
  const tier = String(text).match(/RISK TIER:?\**\s*`?\s*(low|medium|high)\b/i);
  return { riskTier: tier ? tier[1].toLowerCase() : 'medium' };
}

const execFileP = promisify(execFile);

/**
 * A partial clone of `repo` at `<cacheDir>/<owner>-<repo>`, made by criti with
 * fixed arguments (the agent cannot clone; see READ_ONLY), or fetched if it is
 * there already. No working tree: the agent reads with `git show <sha>:<path>`.
 * Group-shared, so a sandboxed study running as another user in the same group
 * can fetch into it. Resolves to its path, or null if it could not be made (a
 * private repo without access, say), and the study then reads through `gh`.
 */
export async function cacheClone(repo, { cacheDir = CACHE_DIR, env = process.env, run = execFileP } = {}) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(String(repo)) || repo.includes('..')) return null;
  const dir = join(cacheDir, repo.replace('/', '-'));
  // A private repo authenticates with the same GitHub token as gh, through gh.
  const git = ['-c', 'credential.helper=', '-c', 'credential.https://github.com.helper=!gh auth git-credential', '-c', 'core.hooksPath=/dev/null'];
  const opts = { env: { ...env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 1 << 20 };
  try {
    if (existsSync(join(dir, '.git')) || existsSync(join(dir, 'HEAD'))) {
      await run('git', [...git, '-C', dir, 'fetch', '--quiet', 'origin'], { ...opts, timeout: 5 * 60_000 });
    } else {
      await run('git', [...git, 'clone', '--quiet', '--filter=blob:none', '--no-checkout', '--config', 'core.sharedRepository=group',
        `https://github.com/${repo}.git`, dir], { ...opts, timeout: 10 * 60_000 });
    }
    return dir;
  } catch {
    return null;
  }
}

/**
 * Study `target`. Resolves to `{ briefing, riskTier }`.
 * `onProgress({ reads })` is called as the agent works.
 *
 * A server can run the agent somewhere else: `bin` and `binArgs` are put in front
 * of Claude Code's own arguments (a sandbox launcher, say), `env` replaces the
 * environment (the person's own GitHub token), and `cacheDir` is their clone cache.
 */
export async function study(target, {
  checkout, onProgress = () => {}, bin = process.env.CRITI_CLAUDE_BIN || 'claude', binArgs = [],
  env = process.env, cacheDir = CACHE_DIR, timeoutMs = 25 * 60_000, clone = cacheClone,
} = {}) {
  mkdirSync(cacheDir, { recursive: true });
  const local = checkout || await clone(target.repo, { cacheDir, env });
  const cwd = local || cacheDir;

  return new Promise((resolvePromise, reject) => {
    const child = spawn(bin, [...binArgs, ...studyArgs(cacheDir)], { cwd, stdio: ['pipe', 'pipe', 'pipe'], env });
    let buffer = '';
    let stderr = '';
    let reads = 0;
    let result = null;
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`The study took longer than ${Math.round(timeoutMs / 60_000)} minutes and was stopped.`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.type === 'assistant') {
          const uses = (event.message?.content || []).filter((b) => b.type === 'tool_use').length;
          if (uses) { reads += uses; onProgress({ reads }); }
        }
        if (event.type === 'result') result = event;
      }
    });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Could not start Claude Code (${bin}): ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (!result || result.is_error || typeof result.result !== 'string' || !result.result.trim()) {
        const why = result?.result || stderr.trim().split('\n').pop() || `exit code ${code}`;
        reject(new Error(`The study failed: ${String(why).slice(0, 400)}`));
        return;
      }
      const briefing = result.result.trim();
      resolvePromise({ briefing, ...parseBriefing(briefing), reads });
    });

    child.stdin.end(studyPrompt(target, local));
  });
}
