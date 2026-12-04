// Follow Windows focus (docs/WINDOWS-FOCUS.md): Windows Focus assist / Do not disturb on → No interruptions with the
// note "Focus on this PC"; off → back to what you had. One way only. A status you set yourself wins.
import type { Availability } from '@dex/core';

export const FOCUS_NOTE = 'Focus on this PC';

/** Your status as the hub has it. */
export interface Mine { availability: Availability; statusText: string | null; availabilityUntil: number | null }
/** What to go back to when Windows focus ends; null when this feature did not set your status. */
export interface Held { availability: Availability; statusText: string | null; until: number | null }
export interface MeUpdate { availability: Availability; statusText: string | null; until?: number | null }

/** One change of Windows focus → the status change to make (if any) and what is held now. */
export function followFocus(on: boolean, me: Mine, held: Held | null, now = Date.now()): { update: MeUpdate | null; held: Held | null } {
  if (on) {
    // already set by us, or you chose No interruptions or Unlisted yourself: leave it
    if (held || me.availability === 'dnd' || me.availability === 'invisible') return { update: null, held };
    return {
      update: { availability: 'dnd', statusText: FOCUS_NOTE, until: null },
      held: { availability: me.availability, statusText: me.statusText, until: me.availabilityUntil },
    };
  }
  if (!held) return { update: null, held: null };
  // you changed your status while Windows focus was on: yours stays
  if (me.availability !== 'dnd' || me.statusText !== FOCUS_NOTE) return { update: null, held: null };
  // a timed status that ran out meanwhile comes back as the hub would have left it: At my desk
  const expired = held.until !== null && held.until <= now;
  return { update: { availability: expired ? 'available' : held.availability, statusText: held.statusText, until: expired ? null : held.until }, held: null };
}

/** Focus assist profile from Windows (0 off, 1 priority only, 2 alarms only) → on, off or unknown. */
export const focusOn = (profile: number): boolean | null => (profile === 0 ? false : profile === 1 || profile === 2 ? true : null);
