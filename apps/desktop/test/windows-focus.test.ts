// Follow Windows focus (docs/WINDOWS-FOCUS.md): on → No interruptions with the note; off → what you had;
// a status you set yourself wins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOCUS_NOTE, focusOn, followFocus, type Mine } from '../src/shared/winfocus.ts';

const desk: Mine = { availability: 'available', statusText: 'Site visit pm', availabilityUntil: null };
const now = 1_000_000;

test('focus on: No interruptions with the note; focus off: the status you had comes back', () => {
  const on = followFocus(true, desk, null, now);
  assert.deepEqual(on.update, { availability: 'dnd', statusText: FOCUS_NOTE, until: null });
  assert.deepEqual(on.held, { availability: 'available', statusText: 'Site visit pm', until: null });
  const shown: Mine = { availability: 'dnd', statusText: FOCUS_NOTE, availabilityUntil: null };
  assert.deepEqual(followFocus(true, shown, on.held, now), { update: null, held: on.held }, 'a second "on" changes nothing');
  const off = followFocus(false, shown, on.held, now);
  assert.deepEqual(off, { update: { availability: 'available', statusText: 'Site visit pm', until: null }, held: null });
});

test('a status you chose yourself wins', () => {
  // already No interruptions or Unlisted: left alone, and nothing to put back later
  assert.deepEqual(followFocus(true, { ...desk, availability: 'dnd' }, null, now), { update: null, held: null });
  assert.deepEqual(followFocus(true, { ...desk, availability: 'invisible' }, null, now), { update: null, held: null });
  // changed while Windows focus was on: yours stays when it ends
  const held = { availability: 'available' as const, statusText: null, until: null };
  assert.deepEqual(followFocus(false, { availability: 'busy', statusText: 'Heads-down on P-12', availabilityUntil: null }, held, now), { update: null, held: null });
  assert.deepEqual(followFocus(false, { availability: 'dnd', statusText: 'Calls only', availabilityUntil: null }, held, now), { update: null, held: null });
  // off without having set anything: nothing
  assert.deepEqual(followFocus(false, desk, null, now), { update: null, held: null });
});

test('a timed status comes back with its end time, or as At my desk if it ran out meanwhile', () => {
  const busy: Mine = { availability: 'busy', statusText: null, availabilityUntil: now + 60_000 };
  const { held } = followFocus(true, busy, null, now);
  const shown: Mine = { availability: 'dnd', statusText: FOCUS_NOTE, availabilityUntil: null };
  assert.deepEqual(followFocus(false, shown, held, now + 1_000).update, { availability: 'busy', statusText: null, until: now + 60_000 });
  assert.deepEqual(followFocus(false, shown, held, now + 120_000).update, { availability: 'available', statusText: null, until: null });
});

test('Windows focus profiles: priority only and alarms only are on; anything else is unknown', () => {
  assert.equal(focusOn(0), false);
  assert.equal(focusOn(1), true);
  assert.equal(focusOn(2), true);
  assert.equal(focusOn(-1), null);
});
