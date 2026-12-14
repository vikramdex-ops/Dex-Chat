// Client-side messaging state: conversations, message timelines, side-tracks, typing and
// drafts. Sends are optimistic (shown instantly, confirmed by the hub, retried with the same
// clientId so they never duplicate). Components subscribe with useChat(selector).
import { authorOf } from './author.ts';
import { alertUser, isPopout } from '../alerts.ts';
import { deliverWithRetry, readUpTo } from './deliver.ts';
import { readImageText } from '../ocr.ts';
import { useSyncExternalStore } from 'react';
import { toShareable } from './sharepaths.ts';
import { isQuestion } from '@dex/core/waiting';
import { alertWanted, keywordHit } from '@dex/core/groups';
import { myKeywords, startKeywords } from './groupRules.ts';
import { startGroupDesk } from '../desk/groups.ts';
import type { Conversation, FileInfo, Message, PublicUser } from '@dex/core';
import { plainPreview } from './format.tsx';
import { notifyTitle, summarize } from './message-summary.ts';
import { observeMessages, startLocalSearch } from '../localsearch/service.ts';

export interface PendingMessage extends Message {
  pending: true;
  failed?: string;
  /** A side-track reply that should also appear in the conversation. */
  alsoToConv?: boolean;
}
export type AnyMessage = Message | PendingMessage;

interface Timeline {
  messages: AnyMessage[];
  hasMore: boolean;
  loading: boolean;
  loaded: boolean;
}

interface ChatState {
  ready: boolean;
  meId: string;
  conversations: Map<string, Conversation>;
  timelines: Map<string, Timeline>;     // key: convId or convId/parentId for side-tracks
  typing: Map<string, Map<string, number>>; // key -> userId -> expiry
  drafts: Map<string, string>;
  version: number;
}

const state: ChatState = {
  ready: false, meId: '', conversations: new Map(), timelines: new Map(), typing: new Map(), drafts: new Map(), version: 0,
};
const listeners = new Set<() => void>();
/** Conversations on screen in a Pane, counted (no notification for them while the window is focused). */
const onScreen = new Map<string, number>();
let directory: () => PublicUser[] = () => [];
/** Conversations the reader marked unread: not marked read again until they leave and come back. */
const held = new Set<string>();
/** A Pane shows a conversation; call the returned function when it stops showing it. */
export function showConversation(id: string): () => void {
  onScreen.set(id, (onScreen.get(id) ?? 0) + 1);
  return () => {
    const n = (onScreen.get(id) ?? 1) - 1;
    if (n > 0) onScreen.set(id, n);
    else { onScreen.delete(id); held.delete(id); }
  };
}
export function holdUnread(convId: string): void { held.add(convId); }
let snapshot = { ...state };

/** Conversations change by replacing the map (copy on write), so screens that read it see the change. */
function putConversation(c: Conversation): void { state.conversations = new Map(state.conversations).set(c.id, c); }

let lastBadge = -1;
function changed(): void {
  state.version++;
  snapshot = { ...state };
  for (const l of listeners) l();
  // attention.tsx draws the count and the tray's words once it runs; until then the bare count
  if (badgeElsewhere) return;
  const badge = attentionCount();
  if (badge !== lastBadge && !isPopout) { lastBadge = badge; window.dex.setBadge?.(badge); }
}
let badgeElsewhere = false;
export function badgeHandledElsewhere(on: boolean): void { badgeElsewhere = on; }
/** Listen to every change of the chat state (outside React). */
export function watchChat(f: () => void): () => void { listeners.add(f); return () => { listeners.delete(f); }; }

export function useChat<T>(select: (s: ChatState) => T): T {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    () => select(snapshot),
  );
}

export const chatState = () => snapshot;
/** The signed-in person, as the directory knows them. */
export const meUser = (): PublicUser | undefined => directory().find((u) => u.id === state.meId);
/** Is a guest looking? What the hub refuses a guest is not shown to one (see guest.ts). */
export const amGuest = (): boolean => meUser()?.role === 'guest';
export const tlKey = (convId: string, parentId?: string | null) => (parentId ? `${convId}/${parentId}` : convId);

// ------------------------------------------------------------------ sync with the hub
let wired = false;
let typingTimer: ReturnType<typeof setInterval> | null = null;
/** The first conversation list, tried again while it has not loaded. */
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAt = 0;

export async function startChat(meId: string, users: () => PublicUser[]): Promise<void> {
  // another account on this PC: nothing of the last one's stays (counts, conversations, what was marked unread)
  if (state.meId && state.meId !== meId) clearChat();
  state.meId = meId;
  directory = users;
  if (!wired) {
    wired = true;
    window.dex.onHubEvent((name, data) => onEvent(name, data));
    startKeywords();
    startGroupDesk();
  }
  if (!typingTimer) {
    typingTimer = setInterval(() => {
      const now = Date.now();
      let dirty = false;
      for (const [key, m] of state.typing) {
        if (![...m.values()].some((exp) => exp < now)) continue;
        // a new map for the key, so whoever shows it sees the change
        state.typing.set(key, new Map([...m].filter(([, exp]) => exp >= now)));
        dirty = true;
      }
      if (dirty) changed();
    }, 1500);
  }
  await refreshConversations();
  // end-to-end encrypted Direct text is searched from an index on this device (localsearch/)
  startLocalSearch(meId);
}

/** Signed out: the conversations, their counts and the taskbar count go. */
export function stopChat(): void {
  if (typingTimer) { clearInterval(typingTimer); typingTimer = null; }
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  if (state.meId) clearChat();
  state.meId = '';
}

function clearChat(): void {
  state.ready = false;
  state.conversations = new Map();
  state.timelines = new Map();
  state.typing = new Map();
  held.clear();
  changed();
}

export async function refreshConversations(): Promise<void> {
  try {
    const list = await window.dex.request('conv.list');
    state.conversations = new Map(list.map((c) => [c.id, c]));
    // what arrived while this device was away is on it now: tell the writers it was delivered
    for (const c of list) if (c.joined && c.lastMessage && c.lastMessage.authorId !== state.meId && (c.delivered?.[state.meId] ?? '') < c.lastMessage.id) ackDelivered(c.id, c.lastMessage.id);
    const first = !state.ready;
    state.ready = true;
    // conversations we had open may have missed messages while offline: reload them
    for (const [key, tl] of state.timelines) if (tl.loaded && !key.includes('/')) void loadLatest(key);
    changed();
    // start-up timing (read by the performance runs): the first paint with the conversations in it
    if (first) requestAnimationFrame(() => setTimeout(() => performance.mark('dex:usable'), 0));
    retryAt = 0;
  } catch {
    // offline: keep what we have. But a first load that failed (a slow phone network timed it out) is tried
    // again, or the Switchboard would wait on an empty list until the next reconnect
    if (!state.ready && !retryTimer) {
      retryAt = Math.min(15000, (retryAt || 1000) * 2);
      retryTimer = setTimeout(() => { retryTimer = null; void refreshConversations(); }, retryAt);
    }
  }
}

function onEvent(name: string, data: unknown): void {
  switch (name) {
    case 'conv.updated': {
      const c = data as Conversation;
      putConversation(c);
      changed();
      break;
    }
    case 'conv.removed': {
      const { convId } = data as { convId: string };
      const next = new Map(state.conversations);
      next.delete(convId);
      state.conversations = next;
      changed();
      break;
    }
    case 'read': {
      const r = data as { convId: string; userId: string; messageId: string };
      const c = state.conversations.get(r.convId);
      if (c) { putConversation({ ...c, reads: { ...c.reads, [r.userId]: r.messageId } }); changed(); }
      break;
    }
    case 'delivered': {
      const r = data as { convId: string; userId: string; messageId: string };
      const c = state.conversations.get(r.convId);
      if (c && (c.delivered?.[r.userId] ?? '') < r.messageId) { putConversation({ ...c, delivered: { ...c.delivered, [r.userId]: r.messageId } }); changed(); }
      break;
    }
    case 'msg.new':
    case 'msg.updated': {
      const m = data as Message;
      upsertMessage(m);
      if (name === 'msg.new') { notifyIncoming(m); if (m.authorId !== state.meId) ackDelivered(m.convId, m.id); }
      else updatedObserver?.({ convId: m.convId, messageId: m.id, deleted: m.deleted, short: m.deleted ? '' : summaryOf(m).short });
      // a message from someone clears their typing indicator
      const writing = state.typing.get(tlKey(m.convId, m.parentId));
      if (writing?.has(m.authorId)) { const next = new Map(writing); next.delete(m.authorId); state.typing.set(tlKey(m.convId, m.parentId), next); }
      changed();
      break;
    }
    case 'typing': {
      const t = data as { convId: string; userId: string; parentId: string | null };
      const key = tlKey(t.convId, t.parentId);
      state.typing.set(key, new Map(state.typing.get(key)).set(t.userId, Date.now() + 5000));
      changed();
      break;
    }
    case 'user.added':
      void refreshConversations();
      break;
  }
}

function upsertMessage(m: AnyMessage): void {
  observeMessages([m]);
  const tl = state.timelines.get(tlKey(m.convId, m.parentId));
  if (!tl) return;
  const msgs = tl.messages.slice();
  // replace an optimistic copy (same clientId) or an older version of the same message
  let i = msgs.findIndex((x) => x.id === m.id || (!!m.clientId && x.clientId === m.clientId));
  if (i >= 0) msgs[i] = m;
  else {
    i = msgs.length;
    while (i > 0 && msgs[i - 1].id > m.id && !('pending' in msgs[i - 1])) i--;
    msgs.splice(i, 0, m);
  }
  state.timelines.set(tlKey(m.convId, m.parentId), { ...tl, messages: msgs });
}

// ------------------------------------------------------------------ loading
export async function loadLatest(convId: string, parentId?: string): Promise<void> {
  const key = tlKey(convId, parentId);
  const cur = state.timelines.get(key);
  state.timelines.set(key, { messages: cur?.messages ?? [], hasMore: cur?.hasMore ?? false, loaded: cur?.loaded ?? false, loading: true });
  changed();
  try {
    const res = await window.dex.request('msg.list', { convId, parentId, limit: 60 });
    observeMessages(res.messages);
    const pending = (state.timelines.get(key)?.messages ?? []).filter((m) => 'pending' in m);
    state.timelines.set(key, { messages: [...res.messages, ...pending], hasMore: res.hasMore, loaded: true, loading: false });
  } catch {
    const tl = state.timelines.get(key)!;
    state.timelines.set(key, { ...tl, loading: false });
  }
  changed();
}

export async function loadOlder(convId: string): Promise<void> {
  const tl = state.timelines.get(convId);
  if (!tl || tl.loading || !tl.hasMore) return;
  const oldest = tl.messages.find((m) => !('pending' in m));
  state.timelines.set(convId, { ...tl, loading: true });
  changed();
  try {
    const res = await window.dex.request('msg.list', { convId, before: oldest?.id, limit: 60 });
    observeMessages(res.messages);
    const now = state.timelines.get(convId)!;
    state.timelines.set(convId, { ...now, messages: [...res.messages, ...now.messages], hasMore: res.hasMore, loading: false });
  } catch {
    state.timelines.set(convId, { ...state.timelines.get(convId)!, loading: false });
  }
  changed();
}

// ------------------------------------------------------------------ actions
const newClientId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * opts.untilSent: keep trying until the hub is back instead of marking it failed (a reply typed in a
 * notification, where nobody is looking at the conversation to press Retry).
 */
export async function sendMessage(convId: string, rawBody: string, parentId?: string | null, files: FileInfo[] = [], opts: { alsoToConv?: boolean; untilSent?: () => void } = {}): Promise<void> {
  held.delete(convId);
  // share paths are stored as UNC (this PC's mapped letters become \\server\share\…), so the
  // message is right for everyone; each reader, the writer too, sees their own drive letter
  const body = toShareable(rawBody);
  const clientId = newClientId();
  const optimistic: PendingMessage = {
    id: `~${clientId}`, convId, authorId: state.meId, body, parentId: parentId ?? null, createdAt: Date.now(),
    editedAt: null, deleted: false, pinned: false, reactions: {}, mentions: [], replyCount: 0, lastReplyAt: null,
    clientId, pending: true, files, forwardedFrom: null, poll: null, form: null, alsoToConv: !!(parentId && opts.alsoToConv),
  };
  const key = tlKey(convId, parentId);
  const tl = state.timelines.get(key) ?? { messages: [], hasMore: false, loaded: true, loading: false };
  state.timelines.set(key, { ...tl, messages: [...tl.messages, optimistic] });
  changed();
  await deliver(optimistic, opts.untilSent);
}

/** Resolves when the app is connected to the hub again. */
function hubBack(): Promise<void> {
  return new Promise((resolve) => {
    const off = window.dex.onState((s: { phase?: string }) => { if (s?.phase === 'ready') { off(); resolve(); } });
    void window.dex.getState().then((s) => { if (s.phase === 'ready') { off(); resolve(); } }).catch(() => {});
  });
}

async function deliver(m: PendingMessage, untilSent?: () => void): Promise<void> {
  const r = await deliverWithRetry(() => window.dex.request('msg.send', { convId: m.convId, body: m.body, parentId: m.parentId ?? undefined, clientId: m.clientId!, files: m.files.map((f) => f.id), ...(m.alsoToConv ? { alsoToConv: true } : {}) }), { untilSent, hubBack });
  if (!r.ok) { markFailed(m, r.error); return; }
  const saved = r.saved;
  upsertMessage(saved);
  changed();
  if (saved.files.length) { const c = state.conversations.get(saved.convId); if (c) readImageText(saved.files, c.kind); }
  // a question in a Direct of two: Nib may offer to track it if it goes unanswered (the hub gets the id, never the text)
  const dc = state.conversations.get(saved.convId);
  if (dc?.kind === 'direct' && dc.members.length === 2 && !saved.parentId && isQuestion(m.body)) void window.dex.request('waiting.question', { messageId: saved.id }).catch(() => undefined);
}

function markFailed(m: PendingMessage, failed: string): void {
  const key = tlKey(m.convId, m.parentId);
  const tl = state.timelines.get(key);
  if (!tl) return;
  state.timelines.set(key, { ...tl, messages: tl.messages.map((x) => (x.clientId === m.clientId ? { ...m, failed } : x)) });
  changed();
}

export function retrySend(m: PendingMessage): void {
  const fresh = { ...m, failed: undefined };
  const key = tlKey(m.convId, m.parentId);
  const tl = state.timelines.get(key);
  if (tl) state.timelines.set(key, { ...tl, messages: tl.messages.map((x) => (x.clientId === m.clientId ? fresh : x)) });
  changed();
  void deliver(fresh);
}

export function discardFailed(m: PendingMessage): void {
  const key = tlKey(m.convId, m.parentId);
  const tl = state.timelines.get(key);
  if (tl) state.timelines.set(key, { ...tl, messages: tl.messages.filter((x) => x.clientId !== m.clientId) });
  changed();
}

let lastTypingSent = 0;
export function notifyTyping(convId: string, parentId?: string | null): void {
  const now = Date.now();
  if (now - lastTypingSent < 3000) return;
  lastTypingSent = now;
  void window.dex.request('typing', { convId, parentId: parentId ?? undefined }).catch(() => {});
}

// delivery receipts: the newest message received per conversation, sent in one batch a moment later
const deliveredOut = new Map<string, string>();
let deliveredTimer: ReturnType<typeof setTimeout> | null = null;
let deliveredOff = false;
function ackDelivered(convId: string, messageId: string): void {
  if (deliveredOff || (deliveredOut.get(convId) ?? '') >= messageId) return;
  deliveredOut.set(convId, messageId);
  deliveredTimer ??= setTimeout(() => {
    deliveredTimer = null;
    const items = [...deliveredOut].map(([c, m]) => ({ convId: c, messageId: m }));
    deliveredOut.clear();
    // an older hub does not know delivery receipts: stop asking until the app starts again
    void window.dex.request('conv.delivered', { items }).catch((e: Error) => { if (/unknown|not supported|no such/i.test(e.message)) deliveredOff = true; });
  }, 400);
}

/**
 * The conversation is read at its newest message: its side-track replies too (they count as unread
 * like any message, and each shows on its parent's reply count in the conversation).
 */
export function markRead(convId: string): void {
  if (held.has(convId)) return;
  const c = state.conversations.get(convId);
  const tl = state.timelines.get(convId);
  const last = tl?.messages.filter((m) => !('pending' in m)).at(-1);
  if (!c || !last) return;
  const upTo = c.lastReplyId && c.lastReplyId > last.id ? c.lastReplyId : last.id;
  if (c.unread === 0 && c.mentions === 0 && c.lastReadId && c.lastReadId >= upTo) return;
  putConversation({ ...c, unread: 0, mentions: 0, lastReadId: upTo });
  changed();
  void window.dex.request('conv.read', { convId, messageId: upTo }).catch(() => {});
}

/**
 * Mark read pressed on a notification: the conversation is read up to that message (later ones
 * stay unread), without opening the app or loading the conversation.
 */
export function markReadUpTo(convId: string, messageId: string): void {
  const c = state.conversations.get(convId);
  const next = c ? readUpTo(c, messageId) : null;
  if (!next) return;
  putConversation(next);
  changed();
  void window.dex.request('conv.read', { convId, messageId, exact: true }).catch(() => {});
}

/**
 * An open side-track in a focused window: read up to its newest reply as replies arrive (not while
 * the reader has marked the conversation unread).
 */
export function markTrackRead(convId: string, replyId: string): void {
  if (held.has(convId)) return;
  markReadUpTo(convId, replyId);
}

/** A reply typed in a notification: in the conversation, or in the side-track the message was in. */
export function replyFromNotification(r: { convId: string; messageId: string; parentId: string | null; text: string }): void {
  if (!state.conversations.has(r.convId)) return;
  markReadUpTo(r.convId, r.messageId);
  let told = false;
  void sendMessage(r.convId, r.text.slice(0, 8000), r.parentId, [], {
    untilSent: () => { if (!told) { told = true; window.dex.notify('Reply waiting', 'Will send when the office hub is back.'); } },
  });
}

export function setDraft(key: string, text: string): void {
  if (text) state.drafts.set(key, text); else state.drafts.delete(key);
  // drafts survive restarts
  try { localStorage.setItem('dex-drafts', JSON.stringify([...state.drafts])); } catch { /* storage full */ }
}

export function loadDrafts(): void {
  try { state.drafts = new Map(JSON.parse(localStorage.getItem('dex-drafts') ?? '[]')); } catch { /* ignore */ }
}

/** Add a conversation we just created or joined, without overwriting a newer live copy. */
export function addConversation(c: Conversation): void {
  const cur = state.conversations.get(c.id);
  if (cur && (cur.lastMessage?.id ?? '') >= (c.lastMessage?.id ?? '') && cur.joined === c.joined) return;
  putConversation(c);
  changed();
}

/** Total that should show on the taskbar: mentions everywhere plus unread Direct messages. */
export function attentionCount(): number {
  let n = 0;
  for (const c of state.conversations.values()) n += c.kind === 'direct' && !c.muted ? c.unread : c.mentions;
  return n;
}

/** The words for a message, as its notification and "While you were away" say them. */
function summaryOf(m: Message, users = new Map(directory().map((u) => [u.id, u] as const))) {
  return summarize(m, { preview: (b) => plainPreview(b, users), nameOf: (id) => users.get(id)?.displayName ?? 'Someone' });
}

/** A conversation's last message as the hub previews it (no message loaded), in the words of "While you were away". */
export function previewShort(body: string): string {
  const users = new Map(directory().map((u) => [u.id, u] as const));
  const text = plainPreview(body, users).split(/\r?\n/)[0].trim();
  if (!text) return 'sent a message';
  if (text.startsWith('🔒')) return 'sent an encrypted message';
  if (text.startsWith('📎')) return `shared ${text.slice(2).trim()}`;
  if (text.startsWith('📊')) return `started a poll: ${text.slice(2).trim().slice(0, 60)}`;
  return `“${text.length > 80 ? `${text.slice(0, 79)}…` : text}”`;
}

function notifyIncoming(m: Message): void {
  if (m.authorId === state.meId || m.system) return;
  // Nib's card about someone in a lobby: the knock's own notification has told you already (meet/knocks.ts)
  if (m.nib?.kind === 'knock') return;
  const c = state.conversations.get(m.convId);
  const mentioned = m.mentions.includes(state.meId) || m.mentions.includes('all');
  const reply = !!m.parentId && !!state.timelines.get(tlKey(m.convId))?.messages.some((p) => p.id === m.parentId && p.authorId === state.meId);
  // one of my keywords (Preferences ▸ Notifications) counts like an @ of me; an encrypted message I cannot read has none
  const keyword = m.e2e !== 'locked' && keywordHit(m.body, myKeywords());
  // my level for this conversation: Everything, Mentions and replies only, or Nothing (the unread count is not touched)
  if (!alertWanted(c?.notify, { mentioned, reply, keyword })) return;
  if (c?.muted && !mentioned) return;
  const focused = document.hasFocus();
  if (onScreen.has(m.convId) && focused) return;
  const users = new Map(directory().map((u) => [u.id, u] as const));
  const who = authorOf(m, users) ?? 'Someone';
  const personal = mentioned || c?.kind === 'direct' || reply || keyword;
  // the words for every kind of message (a file, a voice note, a Nib card…): never a blank notification
  const summary = summaryOf(m, users);
  // "While you were away", the reminder and the count in the title (attention.tsx)
  const count = incomingObserver?.({ convId: m.convId, messageId: m.id, who, short: summary.short, at: m.createdAt, personal, focused, sideTrack: !!m.parentId }) ?? 1;
  if (directory().find((u) => u.id === state.meId)?.availability === 'dnd') return; // no interruptions
  // "parthiban.M", "parthiban.M in P-12 Piping", "parthiban.M mentioned you in P-12 Piping · 3 new"
  const title = notifyTitle({ who, where: c?.kind === 'space' ? c.name ?? 'a Space' : '', group: !!c && c.kind !== 'space' && c.members.length > 2, mentioned, sideTrack: !!m.parentId, count });
  const picture = summary.imageId && (m.files.find((f) => f.id === summary.imageId)?.size ?? Infinity) <= 5e6 ? summary.imageId : undefined;
  const shown = alertUser(personal ? 'personal' : 'message', title, summary.body.slice(0, 300), `dexconnect://conversation/${m.convId}`, { convId: m.convId, messageId: m.id, parentId: m.parentId ?? null, ...(picture ? { imageId: picture } : {}) });
  // the taskbar button flashes until the window is in front: for something for you, or a file
  if (shown && !focused && (personal || m.files.length > 0)) window.dex.flash?.();
}

/** What arrived, for attention.tsx; returns how many are new in that conversation since it was read. */
export interface Incoming { convId: string; messageId: string; who: string; short: string; at: number; personal: boolean; focused: boolean; /** A reply in a side-track (counted as unread like any message). */ sideTrack: boolean }
let incomingObserver: ((i: Incoming) => number) | null = null;
export function observeIncoming(f: ((i: Incoming) => number) | null): void { incomingObserver = f; }

/** A message changed (edited, deleted): "While you were away" shows its current words. */
export interface Updated { convId: string; messageId: string; deleted: boolean; short: string }
let updatedObserver: ((u: Updated) => void) | null = null;
export function observeUpdated(f: ((u: Updated) => void) | null): void { updatedObserver = f; }
