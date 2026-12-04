// Waiting on (docs/WAITING.md): my two lists, kept fresh by the hub's waiting.changed event. The
// amber mark on my own messages comes from here, so the hub adds nothing to every message it sends.
import { useSyncExternalStore } from 'react';
import type { Message, WaitingItem, WaitingLists } from '@dex/core';
import { MENTION_RE } from '@dex/core';
import { NUDGE_TEXT } from '@dex/core/waiting';
import { sendMessage } from '../chat/store.ts';

let lists: WaitingLists = { mine: [], asked: [] };
let mineIds = new Set<string>();
let started = false;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

export function refreshWaiting(): Promise<void> {
  loading ??= window.dex.request('waiting.list').then((r) => {
    lists = r;
    mineIds = new Set(r.mine.map((x) => x.messageId));
    emit();
  }).catch(() => undefined).finally(() => { loading = null; });
  return loading;
}

function start(): void {
  if (started) return;
  started = true;
  window.dex.onHubEvent((name) => { if (name === 'waiting.changed' || name === 'ready') void refreshWaiting(); });
  void refreshWaiting();
}
const subscribe = (cb: () => void) => { start(); listeners.add(cb); return () => { listeners.delete(cb); }; };

export function useWaiting(): WaitingLists { return useSyncExternalStore(subscribe, () => lists); }
/** My own message is waiting for an answer (only I see the mark). */
export function useIsWaiting(messageId: string): boolean { return useSyncExternalStore(subscribe, () => mineIds.has(messageId)); }

/** Mark my message; in an encrypted conversation the app names the people it @mentions (the hub cannot read them). */
export async function markWaiting(m: Message): Promise<WaitingItem> {
  const askedIds = [...new Set([...m.body.matchAll(MENTION_RE)].map((x) => x[1]).filter((x) => x !== 'all'))];
  const item = await window.dex.request('waiting.mark', { messageId: m.id, askedIds });
  await refreshWaiting();
  return item;
}
export async function clearWaiting(messageId: string): Promise<void> {
  await window.dex.request('waiting.clear', { messageId });
  await refreshWaiting();
}
export async function notMine(messageId: string): Promise<void> {
  await window.dex.request('waiting.notMine', { messageId });
  await refreshWaiting();
}
/** The hub records the nudge (once a working day); this app then posts it, so an encrypted Direct stays sealed. */
export async function nudge(item: WaitingItem): Promise<void> {
  await window.dex.request('waiting.nudge', { messageId: item.messageId });
  await sendMessage(item.convId, NUDGE_TEXT, item.parentId ?? item.messageId, [], { alsoToConv: !item.parentId });
  await refreshWaiting();
}

/** Age in working time, in plain words. */
export function ageWords(minutes: number): string {
  if (minutes < 60) return minutes <= 1 ? 'just now' : `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const days = Math.round(h / 8);
  return h < 8 ? `${h} h` : `${days} working day${days === 1 ? '' : 's'}`;
}
