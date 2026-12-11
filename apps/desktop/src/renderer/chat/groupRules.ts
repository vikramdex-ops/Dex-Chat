// What this person may do in a group, as the hub decides it (apps/hub/src/messaging.ts, groups.ts): the app only
// hides what the hub would refuse. Also the person's own notification keywords (Preferences ▸ Notifications),
// kept here so a message's alert can be decided without asking the hub.
import { useSyncExternalStore } from 'react';
import type { Conversation, PublicUser } from '@dex/core';
import { cleanKeywords } from '@dex/core/groups';

/** The group's owner, one of its admins, or an administrator of the office; never a guest or an integration. */
export function managesGroup(c: Conversation, me: PublicUser | undefined): boolean {
  if (!me || me.role === 'guest' || me.role === 'bot') return false;
  return me.role === 'owner' || me.role === 'admin' || c.createdBy === me.id || c.moderators.includes(me.id);
}

/** The group's owner, or an administrator. */
export function ownsGroup(c: Conversation, me: PublicUser | undefined): boolean {
  if (!me || me.role === 'guest' || me.role === 'bot') return false;
  return me.role === 'owner' || me.role === 'admin' || c.createdBy === me.id;
}

/** May write @everyone here (a group that keeps it to its owner and admins refuses it from others). */
export function mayMentionAll(c: Conversation, me: PublicUser | undefined): boolean {
  if (c.kind !== 'space') return false;
  return c.mentionPolicy !== 'moderators' || me?.role === 'bot' || managesGroup(c, me);
}

/** May pin or unpin for everyone here. */
export function mayPin(c: Conversation, me: PublicUser | undefined): boolean {
  return c.kind !== 'space' || c.pinPolicy !== 'moderators' || managesGroup(c, me);
}

/** May add, change or remove the group's links. */
export function mayEditLinks(c: Conversation, me: PublicUser | undefined): boolean {
  if (c.kind !== 'space' || c.archived || c.links === undefined || !me || me.role === 'guest' || me.role === 'bot') return false;
  return c.linkPolicy === 'everyone' || managesGroup(c, me);
}

// ------------------------------------------------------------------ my keywords
let words: string[] = [];
let wired = false;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

function load(): void {
  void window.dex.request('notify.keywords.get').then((r) => { words = cleanKeywords(r.words); emit(); }).catch(() => undefined);
}

/** Fetch my keywords now and again each time the app (re)connects. */
export function startKeywords(): void {
  if (wired) return;
  wired = true;
  window.dex.onHubEvent((name) => { if (name === 'ready') load(); });
  load();
}

export const myKeywords = (): string[] => words;

export function useKeywords(): string[] {
  return useSyncExternalStore((l) => { startKeywords(); listeners.add(l); return () => { listeners.delete(l); }; }, () => words);
}

export async function saveKeywords(list: string[]): Promise<string[]> {
  const r = await window.dex.request('notify.keywords.set', { words: cleanKeywords(list) });
  words = r.words;
  emit();
  return words;
}
