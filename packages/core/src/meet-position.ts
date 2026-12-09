// A browser guest's position ("Piping Lead"): an optional line they type beside their name on the
// meeting page. Like the name, nobody verifies it; it is untrusted text. The hub checks its length
// and characters (positionProblem) before keeping it, and it is shown only as text: beside the
// guest's name in the Room, in the recap's attendance, and in minutes and the decision register
// ("Asha Rao (Piping Lead, guest)"). Nothing is imported here: the meeting page's script uses this file too.
export const GUEST_POSITION_MAX = 60;

/** Letters and digits of any language, spaces, and the few marks a job title uses. No brackets, quotes, colons or line breaks. */
const POSITION_RE = /^[\p{L}\p{M}\p{N} .,&/'+#-]+$/u;

/** A position as typed, with runs of spaces made one and the ends trimmed ('' for anything that is not text). */
export function cleanPosition(v: unknown): string {
  return typeof v === 'string' ? v.replace(/[ \t\u00a0]+/g, ' ').trim() : '';
}

/** Why a position (already cleaned) cannot be kept, in plain words, or null when it can ('' is fine: it is optional). */
export function positionProblem(position: string): string | null {
  if (!position) return null;
  if (position.length > GUEST_POSITION_MAX) return `A position can be up to ${GUEST_POSITION_MAX} characters.`;
  if (!POSITION_RE.test(position) || !/[\p{L}\p{N}]/u.test(position)) return 'A position is letters, digits, spaces and . , & / \' + # - only, for example Piping Lead.';
  return null;
}

/** "Asha Rao (Piping Lead, guest)", or "Asha Rao (guest)" without a position. */
export function guestLabel(name: string, position?: string | null): string {
  return position ? `${name} (${position}, guest)` : `${name} (guest)`;
}

/**
 * Minutes with the people who proposed and approved each decision named as the office should read
 * them: a person with a label (a guest, with their position) is written by it. Names stay as they
 * are everywhere else, so lines still match their speakers.
 */
export function labelDecisionPeople<M extends { decisions: Array<{ proposedBy?: string | null; approvedBy?: string | null }> }>(m: M, people: Array<{ name: string; label?: string }>): M {
  const labels = new Map(people.filter((p) => p.label).map((p) => [p.name, p.label!] as const));
  if (!labels.size) return m;
  const say = <T extends string | null | undefined>(n: T): T => (n && labels.has(n) ? labels.get(n) as T : n);
  return { ...m, decisions: m.decisions.map((d) => ({ ...d, proposedBy: say(d.proposedBy), approvedBy: say(d.approvedBy) })) };
}
