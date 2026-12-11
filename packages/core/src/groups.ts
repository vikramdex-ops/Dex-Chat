// Group rules shared by the hub and the apps (docs/GROUPS.md): who is alerted by a message, personal
// keywords, what a group link may be, and the four templates the app ships with. The hub enforces;
// the apps use the same words so they only hide what the hub would refuse.
import type { GroupLink, GroupTemplate, NotifyLevel } from './protocol.ts';
import { parsePath } from './sharepaths.ts';

export const NOTIFY_LEVELS: readonly NotifyLevel[] = ['all', 'mentions', 'none'];
export const NOTIFY_WORDS: Record<NotifyLevel, string> = { all: 'Everything', mentions: 'Mentions and replies only', none: 'Nothing' };

export const MAX_KEYWORDS = 20;
export const MAX_LINKS = 10;

/** A person's keywords as kept: trimmed, 2 to 40 characters, no duplicates (case ignored), at most 20. */
export function cleanKeywords(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of list) {
    if (typeof v !== 'string') continue;
    const w = v.replace(/[\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (w.length < 2 || seen.has(w.toLowerCase())) continue;
    seen.add(w.toLowerCase());
    out.push(w);
    if (out.length >= MAX_KEYWORDS) break;
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text has one of the words, as a whole word or phrase (case ignored): "P-12513" in "see P-12513 rev B", not in "P-125130". */
export function keywordHit(text: string, words: readonly string[]): boolean {
  if (!text || !words.length) return false;
  const plain = text.replace(/<@([0-9A-Z]{26}|all)>/g, ' ');
  return words.some((w) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(w)}(?![\\p{L}\\p{N}])`, 'iu').test(plain));
}

/**
 * Whether a message alerts someone (sound, pop-up, taskbar flash, phone notification): never at "Nothing";
 * at "Mentions and replies only", an @ of them (or @everyone), a reply to them or one of their keywords.
 * The unread count is not decided here: it counts everything.
 */
export function alertWanted(level: NotifyLevel | undefined, hit: { mentioned: boolean; reply: boolean; keyword: boolean }): boolean {
  if (level === 'none') return false;
  if (level === 'mentions') return hit.mentioned || hit.reply || hit.keyword;
  return true;
}

/** A missed message (phone, browser push) as the person's level for its conversation lets it alert; older hubs send no level: everything. */
export function missedAlerts(i: { notify?: NotifyLevel; mentioned: boolean; reply?: boolean; keyword?: boolean; personal: boolean; kind: 'direct' | 'space' }): boolean {
  return alertWanted(i.notify, { mentioned: i.mentioned, reply: i.reply ?? (i.personal && !i.mentioned && i.kind !== 'direct'), keyword: !!i.keyword });
}

/** What a group link points at, or null when it is not one (a web page, a share path, a dexconnect:// link). */
export function linkKind(url: string): GroupLink['kind'] | null {
  const u = url.trim();
  if (/^https?:\/\/[^\s/]+/i.test(u) && !/\s/.test(u)) return 'web';
  if (/^dexconnect:\/\/[a-z]/i.test(u) && !/\s/.test(u)) return 'app';
  return parsePath(u) ? 'share' : null;
}

type Rules = Pick<GroupTemplate, 'private' | 'postPolicy' | 'addPolicy' | 'mentionPolicy' | 'pinPolicy' | 'linkPolicy' | 'findable'>;
const tpl = (id: string, name: string, description: string, rules: Rules, starter: string[], project = false): GroupTemplate =>
  ({ id, name, description, builtIn: true, createdBy: null, createdAt: 0, ...rules, starter, links: [], project, canRemove: false });

/** The four templates every office has (ids start with "builtin:"). */
export const BUILT_IN_TEMPLATES: readonly GroupTemplate[] = [
  tpl('builtin:project', 'Project group', 'One project, everyone on it. Only the owner and admins can @everyone.', {
    private: false, postPolicy: 'everyone', addPolicy: 'everyone', mentionPolicy: 'moderators', pinPolicy: 'everyone', linkPolicy: 'moderators', findable: false,
  }, ['Kick-off: scope, key dates, where the drawing register and the model are, and who to ask about what. Add the project folder and the register to the links bar above.'], true),
  tpl('builtin:discipline', 'Discipline team', 'A standing team such as Piping, Stress or Civil. Anyone adds people and links.', {
    private: false, postPolicy: 'everyone', addPolicy: 'everyone', mentionPolicy: 'everyone', pinPolicy: 'everyone', linkPolicy: 'everyone', findable: false,
  }, ['Team standards, templates and checklists go in the links bar above. Pin anything the whole team needs to find again.']),
  tpl('builtin:client', 'Client or consultant channel', 'Closed, for working with a client or consultant invited as a guest. The owner and admins add people, pin and link.', {
    private: true, postPolicy: 'everyone', addPolicy: 'moderators', mentionPolicy: 'moderators', pinPolicy: 'moderators', linkPolicy: 'moderators', findable: false,
  }, ['This group can have guests from outside the office: they see everything posted here. Keep internal discussion in the project group.'], true),
  tpl('builtin:announcements', 'Announcements', 'Only the owner and admins post; everyone else reads and replies in side-tracks.', {
    private: false, postPolicy: 'moderators', addPolicy: 'moderators', mentionPolicy: 'moderators', pinPolicy: 'moderators', linkPolicy: 'moderators', findable: false,
  }, ['Announcements only: reply in a message’s side-track. Hush this group or set it to “Mentions and replies only” if you only want the important ones.']),
];
