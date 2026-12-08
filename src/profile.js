/**
 * What criti has learned about you, across interviews.
 *
 * One JSON file, `<home>/profile.json` (`$CRITI_HOME` by default), readable and deletable from the page.
 * The grader rewrites the strengths, blind spots and style after each interview;
 * the history is appended here, in code, so it can only grow by one honest row.
 * The interviewer reads it to probe your blind spots earlier and spend less time
 * where you have been strong.
 */
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { critiHome } from './paths.js';

const file = (home) => join(home, 'profile.json');

export const EMPTY_PROFILE = { strengths: [], blind_spots: [], style: '', history: [] };

/** `home` is one person's criti home: `$CRITI_HOME` locally, one directory per account on a shared server. */
export async function loadProfile(home = critiHome()) {
  try {
    return { ...EMPTY_PROFILE, ...JSON.parse(await readFile(file(home), 'utf8')) };
  } catch {
    return { ...EMPTY_PROFILE };
  }
}

export async function saveProfile(profile, home = critiHome()) {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(file(home), `${JSON.stringify(profile, null, 2)}\n`, { mode: 0o600 });
}

export async function clearProfile(home = critiHome()) {
  await rm(file(home), { force: true });
}

/** Fold one graded interview into the profile. */
export function updatedProfile(profile, { learned, entry }) {
  const clean = (list) => (Array.isArray(list) ? list.map(String).filter(Boolean).slice(0, 8) : []);
  return {
    strengths: clean(learned?.strengths),
    blind_spots: clean(learned?.blind_spots),
    style: String(learned?.style || '').slice(0, 600),
    history: [...(profile.history || []), entry].slice(-50),
  };
}

/** The profile as the interviewer reads it. */
export function profileText(profile) {
  if (!profile || !profile.history?.length) return 'No earlier interviews. You know nothing about this person yet.';
  const recent = profile.history.slice(-5).map((h) =>
    `- ${h.date} ${h.ref} (${h.tier}): ${h.verdict}; ${Object.entries(h.scores || {}).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  return [
    `${profile.history.length} earlier interview(s).`,
    profile.strengths.length ? `Strong at: ${profile.strengths.join('; ')}` : '',
    profile.blind_spots.length ? `Blind spots: ${profile.blind_spots.join('; ')}` : '',
    profile.style ? `How they explain: ${profile.style}` : '',
    `Recent:\n${recent.join('\n')}`,
  ].filter(Boolean).join('\n');
}
