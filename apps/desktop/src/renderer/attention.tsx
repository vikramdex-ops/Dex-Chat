// Not missing things once the notification has gone (rules in attention-logic.ts):
// - the taskbar overlay shows the count (1-9, 9+) and the tray icon its mark and who it is from;
// - a conversation's notification is replaced by the next one and leaves the Action Center once read;
// - one reminder after a few minutes away, if Direct messages or mentions are still unread;
// - "While you were away" on coming back: what arrived, by conversation, to jump to or mark read.
import { useSyncExternalStore } from 'react';
import type { Conversation, PublicUser } from '@dex/core';
import { authorOf } from './chat/author.ts';
import { alertPrefs, alertUser, inQuietHours, isPopout, watchAlertPrefs } from './alerts.ts';
import { AWAY_MIN_MS, AWAY_SHOWN, REMINDER_IDLE, REMINDER_TAG, addAway, awayFromHub, awayUpdated, attentionItems, attentionTotal, awayRows, badgeLabel, nextReminder, reminderDue, reminderText, remindMinutes, toastBook, toastShown, toastsOnReturn, toastsRead, trayTooltip, withdrawsReminder } from './attention-logic.ts';
import type { AttentionConv, AwayItem, AwaySource, ReminderEvent, ReminderState } from './attention-logic.ts';
import { badgeHandledElsewhere, chatState, markReadUpTo, meUser, observeIncoming, observeUpdated, previewShort, useChat, watchChat } from './chat/store.ts';
import { newestId } from './chat/deliver.ts';
import { convTitle } from './chat/Switchboard.tsx';
import { callState } from './rooms/engine.ts';
import { formatTime } from './time.ts';
import { Icon } from './ui.tsx';

/** Which conversations have a notification out, and how many are new in each (attention-logic.ts ToastBook). */
let book = toastBook();
let reminder: ReminderState = REMINDER_IDLE;
/** A step of the reminder; the end of a batch that was reminded about takes the reminder's own notification back. */
function remind(e: ReminderEvent): void {
  if (withdrawsReminder(reminder, e)) window.dex.notifyClear?.(REMINDER_TAG);
  reminder = nextReminder(reminder, e);
}
let away: AwayItem[] = [];
let blurredAt: number | null = null;
let showingAway = false;
let version = 0;
const subs = new Set<() => void>();
const bump = () => { version++; for (const f of subs) f(); };

let users: () => Map<string, PublicUser> = () => new Map();
let meId = '';
const titleOf = (c: Conversation | undefined, people = users()) => (c ? convTitle(c, people, meId) : 'a conversation');
function attentionNow() {
  const people = users();
  // titles only for what counts (a name is looked up per conversation)
  return attentionItems([...chatState().conversations.values()].filter((c) => c.unread > 0 || c.mentions > 0).map((c): AttentionConv => ({
    id: c.id, kind: c.kind === 'space' ? 'space' : 'direct', title: titleOf(c, people), group: c.kind !== 'space' && c.members.length > 2,
    unread: c.unread, mentions: c.mentions, muted: c.muted, joined: c.joined,
  })));
}
const unreadNow = (id: string) => { const c = chatState().conversations.get(id); return !!c && (c.unread > 0 || c.mentions > 0); };
/** What "N new" says: the hub's unread count (a mention is at least one). */
const unreadCount = (c: Conversation | undefined) => (c ? Math.max(c.unread, c.mentions) : 0);
const countNow = (id: string) => unreadCount(chatState().conversations.get(id));

/** Away: what the hub counts that was never announced here (this PC slept, or the connection dropped) gets a row too. */
function syncAway(): void {
  if (blurredAt === null) return;
  const people = users();
  const convs = [...chatState().conversations.values()].filter((c) => c.joined && c.unread > 0).map((c): AwaySource => ({
    id: c.id, title: titleOf(c, people), unread: c.unread, mentions: c.mentions, muted: c.muted, direct: c.kind === 'direct',
    last: c.lastMessage ? { id: c.lastMessage.id, at: c.lastMessage.createdAt, mine: c.lastMessage.authorId === meId, who: authorOf(c.lastMessage, people) ?? 'Someone', short: previewShort(c.lastMessage.body) } : null,
    lastReplyId: c.lastReplyId ?? null,
  }));
  away = awayFromHub(away, convs, blurredAt);
}

let started = false;
/** Nothing of the last account's is counted, listed or reminded about: its notifications go, the taskbar and tray are drawn again. */
function resetAttention(): void {
  for (const id of new Set([...book.fresh.keys(), REMINDER_TAG])) window.dex.notifyClear?.(id);
  book = toastBook(); reminder = REMINDER_IDLE; away = []; showingAway = false; lastLook = '';
  blurredAt = document.hasFocus() ? null : Date.now();
  bump();
}

/** Signed out (this PC left the hub, or the account was turned away): the same clean slate, and the taskbar count goes at once. */
export function stopAttention(): void {
  if (!started || !meId) return;
  meId = '';
  resetAttention();
  onChatChange();
}

export function startAttention(me: string, people: () => Map<string, PublicUser>): void {
  // another account on this PC (chat state already emptied by startChat): redrawn at once, not at the next chat change
  if (started && meId && me !== meId) { resetAttention(); meId = me; users = people; onChatChange(); }
  meId = me;
  users = people;
  if (started || isPopout) return;
  started = true;
  badgeHandledElsewhere(true);
  observeIncoming((i) => {
    const n = toastShown(book, i.convId);
    if (!i.focused) { away = addAway(away, { convId: i.convId, title: titleOf(chatState().conversations.get(i.convId)), who: i.who, short: i.short, at: i.at, personal: i.personal, messageId: i.messageId }); bump(); }
    if (i.personal) remind({ type: 'personal', at: Date.now(), focused: i.focused, convId: i.convId });
    return n;
  });
  // an edited or deleted message: "While you were away" shows it as it is now
  observeUpdated((u) => { const next = awayUpdated(away, u); if (next !== away) { away = next; bump(); } });
  watchChat(onChatChange);
  // the tray's words follow "Show message text" at once
  watchAlertPrefs(() => onChatChange());
  window.addEventListener('blur', () => {
    // leaving with something for you that came while the app was in front: the reminder counts from now
    remind({ type: 'blur', at: Date.now(), pendingIn: attentionNow().map((i) => i.convId) });
    // already away (focus moved again without coming back here): the same absence
    if (blurredAt !== null) return;
    // a new absence starts a new list, unless the last one is still on screen
    if (!showingAway) away = [];
    blurredAt = Date.now();
  });
  window.addEventListener('focus', () => {
    remind({ type: 'focus' });
    // a notification for something read elsewhere before its count arrived goes; anything still unread (side-track replies too) stays until read
    for (const id of toastsOnReturn(book, unreadNow)) window.dex.notifyClear?.(id);
    syncAway();
    const long = blurredAt !== null && Date.now() - blurredAt >= AWAY_MIN_MS;
    blurredAt = null;
    if (long && alertPrefs().awayList !== false && awayRows(away, countNow).length) { showingAway = true; bump(); }
  });
  // started hidden at sign-in to Windows: no blur ever came, yet the person is away
  if (!document.hasFocus()) blurredAt = Date.now();
  setInterval(checkReminder, 30_000);
  onChatChange();
}

// ------------------------------------------------------------------ taskbar, tray, Action Center
let lastLook = '';
function onChatChange(): void {
  // a read conversation: its count starts again and its notification leaves the Action Center
  for (const id of toastsRead(book, unreadNow)) window.dex.notifyClear?.(id);
  // counts from the hub after a reconnect: what came meanwhile joins the list
  syncAway();
  const items = attentionNow();
  const total = attentionTotal(items);
  if (!total) remind({ type: 'cleared' });
  const tooltip = trayTooltip(items, alertPrefs().showPreviews);
  const label = badgeLabel(total);
  const key = `${total}|${label}|${tooltip}`;
  if (key !== lastLook) {
    lastLook = key;
    window.dex.setBadge?.(total, { overlay: label ? drawOverlay(label) : undefined, tooltip, label });
  }
  if (showingAway) {
    // everything on the list was read (here or elsewhere): the list is done
    if (!awayRows(away, countNow).length) { showingAway = false; away = []; }
    bump();
  }
}

/** The taskbar overlay: the count on the app's amber "needs you" tile (styles.css .badge), drawn at 32 px for sharp scaling. */
const overlays = new Map<string, string>();
function drawOverlay(label: string): string | undefined {
  const had = overlays.get(label);
  if (had) return had;
  try {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 32;
    const g = cv.getContext('2d');
    if (!g) return undefined;
    g.fillStyle = '#f7af44';
    g.beginPath();
    g.roundRect(1, 1, 30, 30, 8);
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = '#3a2300';
    g.stroke();
    g.fillStyle = '#3a2300';
    g.font = `700 ${label.length > 1 ? 17 : 22}px "Segoe UI", system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(label, 16, 17);
    const url = cv.toDataURL('image/png');
    overlays.set(label, url);
    return url;
  } catch { return undefined; }
}

// ------------------------------------------------------------------ the reminder
function checkReminder(): void {
  const p = alertPrefs();
  const items = attentionNow();
  // No interruptions, quiet hours, notifications off, in a Room or showing the screen there: later, if still unread
  const silenced = meUser()?.availability === 'dnd' || inQuietHours() || p.notifyFor === 'none' || !!callState().room;
  if (!reminderDue(reminder, { now: Date.now(), minutes: remindMinutes(p.remindAfter), focused: document.hasFocus(), silenced, pending: attentionTotal(items) })) return;
  remind({ type: 'fired' });
  const t = reminderText(items, p.showPreviews);
  alertUser('personal', t.title, t.body, items[0] ? `dexconnect://conversation/${items[0].convId}` : undefined, undefined, { privateBody: t.body, tag: REMINDER_TAG });
}

// ------------------------------------------------------------------ while you were away
const hideAway = () => { showingAway = false; away = []; bump(); };

export function AwayList({ open }: { open: (convId: string) => void }) {
  useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => version);
  const conversations = useChat((s) => s.conversations);
  if (!showingAway) return null;
  const rows = awayRows(away, (id) => unreadCount(conversations.get(id)));
  if (!rows.length) return null;
  const shown = rows.slice(0, AWAY_SHOWN);
  // only what is on screen is marked; the rest of a long list comes up next
  const markAll = () => {
    for (const r of shown) { const c = conversations.get(r.convId); const last = c && newestId(c); if (last) markReadUpTo(r.convId, last); }
    if (rows.length === shown.length) hideAway();
  };
  return (
    <section className="away-list" aria-label="While you were away">
      <header className="away-head">
        <span className="label">While you were away <span className="mono">· {rows.length}</span></span>
        <button className="btn sm" onClick={markAll}>Mark all read</button>
        <button className="icon-btn" onClick={hideAway} aria-label="Close While you were away" title="Close"><Icon name="x" size={14} /></button>
      </header>
      <ul>
        {shown.map((r) => (
          <li key={r.convId}>
            <button className={`away-row${r.personal ? ' personal' : ''}`} onClick={() => open(r.convId)}
              aria-label={`${r.who} ${r.short}${r.title !== r.who ? ` in ${r.title}` : ''}${r.count > 1 ? `, ${r.count} new` : ''}, ${formatTime(r.at)}. Open`}>
              <span className="away-who" translate="no">{r.who}</span>
              <span className="away-what"><span translate="no">{r.short}</span>{r.title !== r.who && <span className="faint" translate="no"> · {r.title}</span>}</span>
              {r.count > 1 && <span className="away-count mono">{r.count} new</span>}
              <time className="mono faint" dateTime={new Date(r.at).toISOString()}>{formatTime(r.at)}</time>
            </button>
          </li>
        ))}
      </ul>
      {rows.length > shown.length && <div className="away-more faint">and {rows.length - shown.length} more conversations</div>}
    </section>
  );
}
