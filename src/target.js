/**
 * Which PR the user means, and where its code can be read.
 *
 * Accepts `https://github.com/owner/repo/pull/123`, `owner/repo#123`, or `123`
 * (in the repository criti was started in). Everything is passed to `gh` and
 * `git` as argv, never through a shell.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const run = promisify(execFile);
const NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export class TargetError extends Error {}

export function parseTarget(input) {
  const text = String(input || '').trim();
  let m = text.match(/^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)/i);
  if (m) return { repo: m[1], number: Number(m[2]) };
  m = text.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/);
  if (m) return { repo: m[1], number: Number(m[2]) };
  m = text.match(/^#?(\d+)$/);
  if (m) return { repo: null, number: Number(m[1]) };
  throw new TargetError('Give a PR link, owner/repo#123, or a PR number.');
}

/** `owner/repo` from a git remote URL, in any of the forms GitHub hands out. */
export function repoFromRemote(url) {
  const m = String(url || '').trim().match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i);
  return m ? m[1] : null;
}

async function originOf(dir) {
  try {
    const { stdout } = await run('git', ['-C', dir, 'remote', 'get-url', 'origin'], { timeout: 5000 });
    return repoFromRemote(stdout);
  } catch {
    return null;
  }
}

/**
 * A local checkout of `repo`, if one is near: the directory criti was started in,
 * its immediate children, and any directory in CRITI_REPOS (colon-separated).
 */
export async function findCheckout(repo, { cwd = process.cwd(), extra = process.env.CRITI_REPOS } = {}) {
  const roots = [cwd, ...String(extra || '').split(':').filter(Boolean)].map((d) => resolve(d));
  const candidates = [];
  for (const root of roots) {
    candidates.push(root);
    try {
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.name.startsWith('.')) candidates.push(join(root, entry.name));
      }
    } catch { /* not a directory we can read */ }
  }
  const wanted = repo.toLowerCase();
  for (const dir of candidates) {
    try {
      if (!(await stat(join(dir, '.git')))) continue;
    } catch {
      continue;
    }
    if ((await originOf(dir))?.toLowerCase() === wanted) return dir;
  }
  return null;
}

/** Resolve to a real PR on GitHub, or throw a sentence saying why not. */
export async function resolveTarget(input, { cwd = process.cwd(), gh = run } = {}) {
  const parsed = parseTarget(input);
  let repo = parsed.repo;
  if (!repo) {
    repo = await originOf(cwd);
    if (!repo) {
      throw new TargetError(
        'A bare PR number needs criti to be started inside that repository. Use owner/repo#123 instead.',
      );
    }
  }
  if (!NAME.test(repo)) throw new TargetError(`"${repo}" is not an owner/repo name.`);

  let pr;
  try {
    const { stdout } = await gh(
      'gh',
      ['pr', 'view', String(parsed.number), '-R', repo, '--json', 'number,url,headRefOid,baseRefName,headRefName,state'],
      { timeout: 30_000 },
    );
    pr = JSON.parse(stdout);
  } catch (err) {
    const why = String(err.stderr || err.message || '').trim().split('\n')[0];
    throw new TargetError(`Could not find ${repo}#${parsed.number} on GitHub: ${why}`);
  }

  return {
    repo,
    number: pr.number,
    url: pr.url,
    headSha: pr.headRefOid,
    base: pr.baseRefName,
    state: pr.state,
    ref: `${repo}#${pr.number}`,
  };
}
