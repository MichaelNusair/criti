import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));

/** The repository root: where `skills/`, `web/` and `extension/` live. */
export const ROOT = join(here, '..');

/** The prompts, shared with the Claude Code skill so the two cannot drift apart. */
export const SKILL_DIR = join(ROOT, 'skills', 'criti');

/** Where criti keeps sessions, verdicts and your profile. */
export const critiHome = (env = process.env) => env.CRITI_HOME || join(homedir(), '.criti');

export function readPrompt(name) {
  return readFileSync(join(SKILL_DIR, name), 'utf8');
}
