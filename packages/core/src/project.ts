// A Space's project number (a job number such as P-12, P-12513 or J4410). It is a field of the
// Space on the hub. Before it was one, the number was read out of the Space's name or description;
// projectFromText is that reading, used once by the hub to fill the field for Spaces made earlier
// (apps/hub/src/messaging.ts) and by apps talking to a hub that has no field yet.

/**
 * A job number inside other text. Never a piece of a longer code: not after "x-" or "x." (the P-1001 in
 * line 6-P-1001-A1, the AB-12 in X-AB-12) and not before a decimal (the B31 in B31.3).
 */
export const JOB_RE = /(?<![A-Za-z0-9][-.])\b[A-Z]{1,3}-?\d{2,6}\b(?!\.\d)/;
/** A job number by itself, as someone types it. */
export const JOB_ONLY = /^[A-Z]{1,3}-?\d{2,6}$/;

/** Topics the hub writes for a meeting's chat: nothing in them is a project number. */
const HUB_TOPIC = /^(Meeting thread: |Meeting \d{3}-\d{3}-\d{3}|Webinar \d{3}-\d{3}-\d{3}:)/;
/** The number at the front of a description, the way Group details wrote it: "P-12513" or "P-12513 · the rest". */
const FRONT = /^([A-Z]{1,3}-?\d{2,6})(?: · ([\s\S]*))?$/;

/** What someone typed as a project number, tidied (upper case), or null when it is not one. Empty is "none". */
export function cleanProject(raw: unknown): { ok: true; project: string | null } | { ok: false } {
  if (raw === null || raw === undefined) return { ok: true, project: null };
  if (typeof raw !== 'string') return { ok: false };
  const t = raw.trim().toUpperCase();
  if (!t) return { ok: true, project: null };
  return JOB_ONLY.test(t) ? { ok: true, project: t } : { ok: false };
}

/**
 * The project number a Space carried in its text, and its description afterwards. A number at the
 * front of the description (as Group details wrote it) is taken out of it; a number in the name, or
 * further along in the description, is copied and the text is left exactly as it was.
 */
export function projectFromText(name: string | null, topic: string | null): { project: string | null; topic: string | null } {
  const t = topic ?? '';
  const hub = HUB_TOPIC.test(t);
  const front = hub ? null : t.match(FRONT);
  if (front) return { project: front[1], topic: front[2]?.trim() || null };
  const found = (name ?? '').match(JOB_RE)?.[0] ?? (hub ? null : t.match(JOB_RE)?.[0]) ?? null;
  return { project: found, topic };
}
