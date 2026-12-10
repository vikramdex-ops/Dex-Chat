// What needs the person, once a notification has gone: the count on the taskbar and tray, the
// tray's words, the one reminder after a while, and the "While you were away" list. Pure (no window,
// no timers), so the rules are unit-tested; attention.tsx runs them.

/** A conversation, as far as attention goes. */
export interface AttentionConv {
  id: string;
  kind: 'direct' | 'space';
  /** As the Switchboard names it: the person, the group or the Space. */
  title: string;
  /** Three or more people in a Direct conversation. */
  group?: boolean;
  unread: number;
  mentions: number;
  muted: boolean;
  joined?: boolean;
}

/** What one conversation holds for you: unread Direct messages, or mentions anywhere. */
export interface AttentionItem { convId: string; title: string; count: number; from: boolean }

/** Direct messages (not hushed) by their unread count, Spaces and groups by their mentions; the same rule as the taskbar always used. */
export function attentionItems(convs: Iterable<AttentionConv>): AttentionItem[] {
  const out: AttentionItem[] = [];
  for (const c of convs) {
    if (c.joined === false) continue;
    const count = c.kind === 'direct' && !c.muted ? c.unread : c.mentions;
    if (count > 0) out.push({ convId: c.id, title: c.title, count, from: c.kind === 'direct' && !c.group });
  }
  return out.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
}

export const attentionTotal = (items: AttentionItem[]) => items.reduce((n, i) => n + i.count, 0);

/** The figure on the taskbar overlay: 1 to 9, then 9+. */
export function badgeLabel(n: number): string {
  return n <= 0 ? '' : n > 9 ? '9+' : String(Math.floor(n));
}

/** "2 from parthiban.M, 1 in Office" (names only when message details may be shown). */
function breakdown(items: AttentionItem[], max: number): string {
  const parts = items.slice(0, max).map((i) => `${i.count} ${i.from ? 'from' : 'in'} ${i.title}`);
  return items.length > max ? `${parts.join(', ')} and ${items.length - max} more` : parts.join(', ');
}

/** The tray icon's tooltip; Windows cuts tooltips at 127 characters, so it stays under. */
export function trayTooltip(items: AttentionItem[], showNames: boolean, status?: string): string {
  const total = attentionTotal(items);
  if (!total) return status ? `Dexterity Connect - ${status}` : 'Dexterity Connect';
  const head = `Dexterity Connect - ${total} unread`;
  if (!showNames) return head;
  for (let max = 3; max >= 1; max--) {
    const s = `${head} (${breakdown(items, max)})`;
    if (s.length <= 127) return s;
  }
  return head;
}

/** The reminder toast, once per batch. With message details hidden it names no one. */
export function reminderText(items: AttentionItem[], showNames: boolean): { title: string; body: string } {
  const total = attentionTotal(items);
  const title = total === 1 ? '1 message is still waiting for you' : `${total} messages are still waiting for you`;
  return { title, body: showNames ? `${breakdown(items, 3)}.` : 'Open Dexterity Connect to read them.' };
}

// ------------------------------------------------------------------ the reminder
/**
 * One batch of things for you: it starts with the first Direct message or mention that arrives
 * while the app is not in front, and ends when the person comes back to the app or reads them all.
 * A batch is reminded about at most once.
 */
export interface ReminderState {
  since: number | null; fired: boolean;
  /** Conversations where something for you came while the app was in front: a batch starts if the person leaves with one of them unread. */
  waiting?: string[];
}
export const REMINDER_IDLE: ReminderState = { since: null, fired: false };
export type ReminderEvent = { type: 'personal'; at: number; focused: boolean; convId?: string }
  /** `pendingIn`: the conversations with something for you still unread at that moment. */
  | { type: 'blur'; at: number; pendingIn: readonly string[] }
  | { type: 'focus' } | { type: 'cleared' } | { type: 'fired' };

export function nextReminder(s: ReminderState, e: ReminderEvent): ReminderState {
  switch (e.type) {
    case 'personal': {
      if (s.since !== null) return s;
      if (!e.focused) return { since: e.at, fired: false };
      const had = s.waiting ?? [];
      return e.convId === undefined || had.includes(e.convId) ? { ...s, waiting: had } : { ...s, waiting: [...had, e.convId] };
    }
    // only what came while the app was in front counts: an older item still unread (already part of an earlier batch) does not start a new one
    case 'blur': return s.since === null && !!s.waiting?.some((id) => e.pendingIn.includes(id)) ? { since: e.at, fired: false } : s;
    case 'focus': case 'cleared': return REMINDER_IDLE;
    case 'fired': return s.since === null ? s : { ...s, fired: true };
  }
}

export interface ReminderCheck {
  now: number;
  /** Minutes after the batch began; 0 is off. */
  minutes: number;
  focused: boolean;
  /** No interruptions, quiet hours, in a call or showing the screen: wait, and remind once it is over (if still unread). */
  silenced: boolean;
  /** Things for you still unread. */
  pending: number;
}

export function reminderDue(s: ReminderState, c: ReminderCheck): boolean {
  return c.minutes > 0 && s.since !== null && !s.fired && !c.focused && !c.silenced && c.pending > 0 && c.now - s.since >= c.minutes * 60_000;
}

/** The choices in Preferences; unset is 5 minutes. */
export const REMIND_CHOICES = [0, 5, 15, 30] as const;
export type RemindAfter = typeof REMIND_CHOICES[number];
export const remindMinutes = (v: unknown): RemindAfter => (REMIND_CHOICES as readonly unknown[]).includes(v) ? v as RemindAfter : 5;

// ------------------------------------------------------------------ while you were away
export interface AwayItem { convId: string; title: string; who: string; short: string; at: number; personal: boolean; /** The message it is (live), to follow its edits; none for a row made from the hub's counts. */ messageId?: string }
export interface AwayRow extends AwayItem { count: number }

/** Away this long before the list is offered on coming back. */
export const AWAY_MIN_MS = 60_000;

export function addAway(list: AwayItem[], item: AwayItem, max = 200): AwayItem[] {
  const next = [...list, item];
  return next.length > max ? next.slice(next.length - max) : next;
}

/**
 * One row per conversation still unread: its newest item; things for you first, then the newest.
 * "N new" is the conversation's unread count as the hub gives it (`unread`), so it matches the
 * Switchboard, includes what arrived while this PC slept and drops what was deleted.
 */
export function awayRows(list: AwayItem[], unread: (convId: string) => number): AwayRow[] {
  const by = new Map<string, AwayRow>();
  for (const i of list) {
    const n = unread(i.convId);
    if (n <= 0) continue;
    const had = by.get(i.convId);
    by.set(i.convId, had ? { ...(i.at >= had.at ? i : had), count: n, personal: had.personal || i.personal } : { ...i, count: n });
  }
  return [...by.values()].sort((a, b) => Number(b.personal) - Number(a.personal) || b.at - a.at);
}

/** A message was edited or deleted: its row says what it says now, or goes (the conversation's other items stay). */
export function awayUpdated(list: AwayItem[], u: { messageId: string; deleted: boolean; short: string }): AwayItem[] {
  if (!list.some((i) => i.messageId === u.messageId)) return list;
  return u.deleted ? list.filter((i) => i.messageId !== u.messageId) : list.map((i) => (i.messageId === u.messageId ? { ...i, short: u.short } : i));
}

/** The time a message id was made (ids start with it, in Crockford base32). */
export function idTime(id: string): number {
  const A = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let t = 0;
  for (const ch of id.slice(0, 10)) { const v = A.indexOf(ch); if (v < 0) return 0; t = t * 32 + v; }
  return t;
}

/** A conversation as the hub counts it, for rows of things that were never announced live (synced after sleep or a reconnect). */
export interface AwaySource {
  id: string; title: string; unread: number; mentions: number; muted: boolean; direct: boolean;
  /** The last message in the conversation itself, as the hub previews it; `who` and `short` already in words. */
  last: { id: string; at: number; mine: boolean; who: string; short: string } | null;
  lastReplyId: string | null;
}

/** Rows for what came since `since` and was not announced here: from the last message, or a side-track reply. */
export function awayFromHub(list: AwayItem[], convs: Iterable<AwaySource>, since: number): AwayItem[] {
  const have = new Set(list.map((i) => i.convId));
  const add: AwayItem[] = [];
  for (const c of convs) {
    if (have.has(c.id) || c.unread <= 0 || (c.muted && !c.mentions)) continue;
    const personal = c.direct || c.mentions > 0;
    if (c.last && !c.last.mine && c.last.at >= since) add.push({ convId: c.id, title: c.title, who: c.last.who, short: c.last.short, at: c.last.at, personal });
    else if (c.lastReplyId && idTime(c.lastReplyId) >= since) add.push({ convId: c.id, title: c.title, who: c.title, short: 'new side-track replies', at: idTime(c.lastReplyId), personal });
  }
  return add.length ? [...list, ...add] : list;
}

// ------------------------------------------------------------------ notifications out
/**
 * Which conversations have a notification out. `fresh`: new messages per conversation since it was
 * read (the count in the title), side-track replies included: the hub counts them as unread like
 * any other message. `seenUnread`: of those, the ones already seen unread (a message is announced
 * before its conversation's unread count arrives, and must not pass for read meanwhile).
 */
export interface ToastBook { fresh: Map<string, number>; seenUnread: Set<string> }
export const toastBook = (): ToastBook => ({ fresh: new Map(), seenUnread: new Set() });

/** A message was announced; returns how many are new in its conversation, for the title. */
export function toastShown(b: ToastBook, convId: string): number {
  const n = (b.fresh.get(convId) ?? 0) + 1;
  b.fresh.set(convId, n);
  return n;
}

/** After any change of the chat state: the conversations read since, whose notification is taken back. */
export function toastsRead(b: ToastBook, unread: (convId: string) => boolean): string[] {
  const out: string[] = [];
  for (const id of [...b.fresh.keys()]) {
    if (unread(id)) { b.seenUnread.add(id); continue; }
    if (!b.seenUnread.has(id)) continue;
    b.seenUnread.delete(id); b.fresh.delete(id);
    out.push(id);
  }
  return out;
}

/** Back in the app: what is no longer unread goes (read elsewhere before its count arrived). What is still unread stays until it is read. */
export function toastsOnReturn(b: ToastBook, unread: (convId: string) => boolean): string[] {
  const out: string[] = [];
  for (const id of [...b.fresh.keys()]) if (!unread(id)) { b.fresh.delete(id); b.seenUnread.delete(id); out.push(id); }
  return out;
}

/** The reminder's own notification (not a conversation's): taken back when its batch ends. */
export const REMINDER_TAG = 'reminder';
export function withdrawsReminder(s: ReminderState, e: ReminderEvent): boolean {
  return s.fired && (e.type === 'focus' || e.type === 'cleared');
}

/** Rows of "While you were away" on screen at once; Mark all read marks these. */
export const AWAY_SHOWN = 6;
