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
export interface ReminderState { since: number | null; fired: boolean; /** Something for you came while the app was in front: a batch starts if the person leaves with it unread. */ waiting?: boolean }
export const REMINDER_IDLE: ReminderState = { since: null, fired: false };
export type ReminderEvent = { type: 'personal'; at: number; focused: boolean } | { type: 'blur'; at: number; pending: number } | { type: 'focus' } | { type: 'cleared' } | { type: 'fired' };

export function nextReminder(s: ReminderState, e: ReminderEvent): ReminderState {
  switch (e.type) {
    case 'personal': return s.since !== null ? s : e.focused ? { ...s, waiting: true } : { since: e.at, fired: false };
    case 'blur': return s.since === null && s.waiting && e.pending > 0 ? { since: e.at, fired: false } : s;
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
export interface AwayItem { convId: string; title: string; who: string; short: string; at: number; personal: boolean }
export interface AwayRow extends AwayItem { count: number }

/** Away this long before the list is offered on coming back. */
export const AWAY_MIN_MS = 60_000;

export function addAway(list: AwayItem[], item: AwayItem, max = 200): AwayItem[] {
  const next = [...list, item];
  return next.length > max ? next.slice(next.length - max) : next;
}

/** One row per conversation still unread: its newest item and how many came; things for you first, then the newest. */
export function awayRows(list: AwayItem[], stillUnread: (convId: string) => boolean): AwayRow[] {
  const by = new Map<string, AwayRow>();
  for (const i of list) {
    if (!stillUnread(i.convId)) continue;
    const had = by.get(i.convId);
    by.set(i.convId, had ? { ...(i.at >= had.at ? i : had), count: had.count + 1, personal: had.personal || i.personal } : { ...i, count: 1 });
  }
  return [...by.values()].sort((a, b) => Number(b.personal) - Number(a.personal) || b.at - a.at);
}

// ------------------------------------------------------------------ notifications out
/**
 * Which conversations have a notification out. `fresh`: new messages per conversation since it was
 * read (the count in the title). `seenUnread`: of those, the ones already seen unread (a message is
 * announced before its conversation's unread count arrives, and must not pass for read meanwhile).
 * `loose`: conversations with a side-track reply announced; the hub counts unread only in the
 * conversation itself, so such a notification is never "read" and goes on coming back to the app.
 */
export interface ToastBook { fresh: Map<string, number>; seenUnread: Set<string>; loose: Set<string> }
export const toastBook = (): ToastBook => ({ fresh: new Map(), seenUnread: new Set(), loose: new Set() });

/** A message was announced; returns how many are new in its conversation, for the title. */
export function toastShown(b: ToastBook, convId: string, sideTrack: boolean): number {
  if (sideTrack) { b.loose.add(convId); return 1; }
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
    b.seenUnread.delete(id); b.fresh.delete(id); b.loose.delete(id);
    out.push(id);
  }
  return out;
}

/** Back in the app: what is no longer unread goes (a side-track reply, something read elsewhere before its count arrived). */
export function toastsOnReturn(b: ToastBook, unread: (convId: string) => boolean): string[] {
  const out = new Set<string>();
  for (const id of [...b.fresh.keys()]) if (!unread(id)) { b.fresh.delete(id); b.seenUnread.delete(id); out.add(id); }
  for (const id of b.loose) if (!b.fresh.has(id)) out.add(id);
  b.loose.clear();
  return [...out];
}

/** The reminder's own notification (not a conversation's): taken back when its batch ends. */
export const REMINDER_TAG = 'reminder';
export function withdrawsReminder(s: ReminderState, e: ReminderEvent): boolean {
  return s.fired && (e.type === 'focus' || e.type === 'cleared');
}

/** Rows of "While you were away" on screen at once; Mark all read marks these. */
export const AWAY_SHOWN = 6;
