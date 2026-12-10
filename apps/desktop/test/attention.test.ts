// What needs you once the toast has gone (renderer/attention-logic.ts): the taskbar and tray, the
// one reminder per batch, and "While you were away".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REMINDER_IDLE, addAway, attentionItems, awayRows, badgeLabel, nextReminder, reminderDue, reminderText, remindMinutes, trayTooltip } from '../src/renderer/attention-logic.ts';
import type { AttentionConv, ReminderState } from '../src/renderer/attention-logic.ts';

const convs: AttentionConv[] = [
  { id: 'd1', kind: 'direct', title: 'parthiban.M', unread: 2, mentions: 0, muted: false },
  { id: 's1', kind: 'space', title: 'Office', unread: 9, mentions: 1, muted: false },
  { id: 's2', kind: 'space', title: 'Piping', unread: 4, mentions: 0, muted: false },
  { id: 'd2', kind: 'direct', title: 'Hushed', unread: 5, mentions: 0, muted: true },
];

test('the count: unread Direct messages and mentions, as the taskbar always counted', () => {
  const items = attentionItems(convs);
  assert.deepEqual(items.map((i) => [i.convId, i.count]), [['d1', 2], ['s1', 1]]);
  assert.equal(badgeLabel(0), '');
  assert.equal(badgeLabel(3), '3');
  assert.equal(badgeLabel(9), '9');
  assert.equal(badgeLabel(10), '9+');
});

test('the tray tooltip names who and where, unless message details are hidden', () => {
  const items = attentionItems(convs);
  assert.equal(trayTooltip(items, true), 'Dexterity Connect - 3 unread (2 from parthiban.M, 1 in Office)');
  assert.equal(trayTooltip(items, false), 'Dexterity Connect - 3 unread');
  assert.equal(trayTooltip([], true, 'Connected to Office hub'), 'Dexterity Connect - Connected to Office hub');
  const many = Array.from({ length: 8 }, (_, i) => ({ convId: `c${i}`, title: `A rather long Space name number ${i}`, count: 1, from: false }));
  assert.ok(trayTooltip(many, true).length <= 127);
  assert.equal(reminderText(items, false).body, 'Open Dexterity Connect to read them.');
  assert.equal(reminderText(items, true).title, '3 messages are still waiting for you');
});

test('the reminder: once per batch, after the chosen minutes, never while focused or silenced', () => {
  const min = 60_000;
  let s: ReminderState = REMINDER_IDLE;
  s = nextReminder(s, { type: 'personal', at: 0, focused: true });
  assert.equal(s.since, null, 'arrived while the app was in front: no batch');
  s = nextReminder(s, { type: 'personal', at: 1000, focused: false });
  s = nextReminder(s, { type: 'personal', at: 2 * min, focused: false });
  assert.equal(s.since, 1000, 'the batch began with the first');
  const check = { now: 1000 + 5 * min, minutes: 5, focused: false, silenced: false, pending: 2 };
  assert.equal(reminderDue(s, { ...check, now: 1000 + 4 * min }), false, 'not yet');
  assert.equal(reminderDue(s, check), true);
  assert.equal(reminderDue(s, { ...check, silenced: true }), false, 'No interruptions, a call or quiet hours');
  assert.equal(reminderDue(s, { ...check, focused: true }), false);
  assert.equal(reminderDue(s, { ...check, pending: 0 }), false, 'all read on another device');
  assert.equal(reminderDue(s, { ...check, minutes: 0 }), false, 'off');
  s = nextReminder(s, { type: 'fired' });
  s = nextReminder(s, { type: 'personal', at: 6 * min, focused: false });
  assert.equal(reminderDue(s, { ...check, now: 60 * min }), false, 'not repeated in the same batch');
  s = nextReminder(s, { type: 'focus' });
  assert.deepEqual(s, REMINDER_IDLE, 'coming back ends the batch');
  s = nextReminder(s, { type: 'personal', at: 70 * min, focused: false });
  assert.equal(reminderDue(s, { ...check, now: 75 * min }), true, 'a new batch is reminded again');
  assert.deepEqual(nextReminder(s, { type: 'cleared' }), REMINDER_IDLE);
  assert.equal(remindMinutes(undefined), 5);
  assert.equal(remindMinutes(0), 0);
  assert.equal(remindMinutes(7), 5);
});

test('while you were away: one row per unread conversation, things for you first', () => {
  let list = addAway([], { convId: 's2', title: 'Piping', who: 'Asha', short: '“rev B”', at: 10, personal: false });
  list = addAway(list, { convId: 'd1', title: 'parthiban.M', who: 'parthiban.M', short: 'shared Local Element Forces.xlsx', at: 20, personal: true });
  list = addAway(list, { convId: 's2', title: 'Piping', who: 'Ravi', short: '“ok”', at: 30, personal: false });
  list = addAway(list, { convId: 'gone', title: 'Read since', who: 'X', short: 'y', at: 40, personal: true });
  const rows = awayRows(list, (id) => id !== 'gone');
  assert.deepEqual(rows.map((r) => [r.convId, r.count, r.who]), [['d1', 1, 'parthiban.M'], ['s2', 2, 'Ravi']]);
  assert.equal(addAway(Array.from({ length: 5 }, (_, i) => ({ ...list[0], at: i })), list[0], 5).length, 5);
});
