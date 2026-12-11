// Desk ▸ Groups (docs/GROUPS.md): requests to join a closed group I own or help run, and suggestions for groups I
// own (archive a quiet group, an administrator asking me to look at one). Kept fresh by the hub's
// group.desk.changed event. Someone who asked to join hears the answer as a toast.
import { useSyncExternalStore } from 'react';
import type { Ops } from '@dex/core';

type Items = Ops['group.desk']['res'];
let items: Items = { requests: [], suggestions: [] };
let started = false;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

export function refreshGroupDesk(): Promise<void> {
  loading ??= window.dex.request('group.desk').then((r) => { items = r; emit(); }).catch(() => undefined).finally(() => { loading = null; });
  return loading;
}

/** Listen for changes and answers (called once the chat starts). */
export function startGroupDesk(): void {
  if (started) return;
  started = true;
  window.dex.onHubEvent((name, data) => {
    if (name === 'group.desk.changed' || name === 'ready') void refreshGroupDesk();
    if (name === 'group.join.answered') {
      const a = data as { name?: string; approved?: boolean };
      window.dispatchEvent(new CustomEvent('dex-toast', { detail: a.approved ? `You are in ${a.name ?? 'the group'} now: its owner let you in` : `Your request to join ${a.name ?? 'the group'} was declined` }));
    }
  });
  void refreshGroupDesk();
}

export function useGroupDesk(): Items {
  return useSyncExternalStore((l) => { startGroupDesk(); listeners.add(l); return () => { listeners.delete(l); }; }, () => items);
}
