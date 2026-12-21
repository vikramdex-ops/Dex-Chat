// What a guest is offered. The hub decides what a guest may do (apps/hub) and refuses the rest; the
// screens here leave out what it would refuse, so a guest never presses a button that only says no.
// Who is looking: amGuest() in chat/store.ts.

/** The slash commands that work for a guest. A command that is not here is not offered to one. */
const GUEST_COMMANDS = new Set(['remind', 'poll', 'call', 'video', 'schedule', 'status', 'here', 'headsdown', 'quiet', 'unlisted', 'me', 'shrug', 'help']);
export const commandsFor = <T extends { command: string }>(guest: boolean, all: T[]): T[] => (guest ? all.filter((c) => GUEST_COMMANDS.has(c.command)) : all);

/** Lenses that are the office's own: the notice board. */
const OFFICE_LENSES = new Set(['notices']);
export const mayOpen = (guest: boolean, lens: string): boolean => !guest || !OFFICE_LENSES.has(lens);
export const lensesFor = <T extends { id: string }>(guest: boolean, all: T[]): T[] => (guest ? all.filter((l) => mayOpen(true, l.id)) : all);
