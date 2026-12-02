// Follow-up meetings: worked out when the minutes are written, told to the organiser only,
// created as a Calendar event in the same thread with its agenda, or dismissed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalEvent, FollowUp, MeetingInfo, RoomInfo } from '@dex/core';
import { planFollowUp } from '@dex/core';
import { cleanups, me, nextEvent, office, send } from './office.ts';

test.after(async () => { for (const c of cleanups.splice(0)) await c(); });
const HOUR = 3600_000;

test('the planner: open items, a time everyone is free after the earliest due date, an agenda', () => {
  const t = Date.parse('2026-12-02T10:00:00');
  const ap = (n: number, owner: string, due: string | null) => ({ id: `ap${n}`, convId: 'c', occurrenceId: 'o', n, text: `Task ${n}`, sealed: false, ownerId: owner, ownerName: null, due, status: 'open' as const, createdBy: 'h', createdAt: t, updatedAt: t, doneAt: null, doneBy: null, messageId: `m${n}`, source: 'chat' as const });
  const busyAt = new Date('2026-12-07T10:00:00').getTime();
  const p = planFollowUp({
    occurrence: { id: 'o', title: 'Utilities review', hostId: 'h', startedAt: t, endedAt: t + HOUR },
    minutes: { overview: '', summary: [], topics: [], decisions: [{ text: 'Use the south rack', at: t, by: 'Ravi', status: 'deferred', proposedBy: 'Ravi' }], actions: [], questions: [{ text: 'Priya asked who will talk to the client.', at: t, by: 'Priya' }], speakers: [], empty: false },
    actions: [ap(1, 'r', '2026-12-04'), ap(2, 'r', null)],
    agenda: [{ id: 'g', n: 1, text: 'Tie-in window', minutes: 10, doneAt: null }],
    attendance: [{ userId: 'h', name: 'Priya', guest: false, firstJoin: t, lastLeave: t, totalMs: 1, joins: 1 }, { userId: 'r', name: 'Ravi', guest: false, firstJoin: t, lastLeave: t, totalMs: 1, joins: 1 }],
    nextSlot: null,
    busy: [{ id: 'r', startAt: busyAt, endAt: busyAt + 2 * HOUR }],
    workday: { start: '09:30', end: '18:00', isWorkday: (d) => ![0, 6].includes(new Date(`${d}T12:00:00`).getDay()) },
    now: t + 2 * HOUR,
    nameOf: (id) => ({ h: 'Priya', r: 'Ravi' } as Record<string, string>)[id] ?? '?',
  });
  assert.equal(p.needed, true);
  assert.deepEqual(p.reasons, ['1 question nobody answered', '1 decision left open', '2 action points still open', '1 agenda item not reached']);
  assert.equal(p.mode, 'new');
  // the earliest due is Friday 4 Dec: the day after is Saturday, so Monday 7 Dec, not at 10:00 (Ravi is busy)
  const s = new Date(p.startAt);
  assert.equal(s.getDate(), 7);
  assert.ok(s.getHours() * 60 + s.getMinutes() >= 12 * 60 || s.getHours() < 10, `a free time: ${s.toString()}`);
  assert.equal(p.allFree, true);
  assert.ok(p.participants.some((x) => x.userId === 'r' && x.why.some((w) => /AP-01/.test(w))));
  assert.ok(p.agenda.some((a) => /^Decide: Use the south rack/.test(a.text)));
  assert.ok(p.agenda.some((a) => /^Answer: who will talk to the client/.test(a.text)), JSON.stringify(p.agenda));
});

test('a meeting with open points: its organiser hears of a follow-up and creates it in the same thread', async () => {
  const { priya, ravi } = await office();
  const start = Date.now() + 10 * 60_000;
  const ev = await priya.request('cal.create', { title: 'Utilities review', startAt: start, endAt: start + HOUR, attendees: [me(ravi)], online: true }) as CalEvent;
  const m = await priya.request('meet.event', { eventId: ev.id }) as MeetingInfo;
  const room = (await priya.request('meet.join', { id: m.id }) as { room: RoomInfo }).room;
  await ravi.request('meet.join', { id: m.id });
  const msg = await send(priya, ev.convId!, 'Ravi to update the isometrics');
  await priya.request('ap.create', { messageId: msg.id, ownerId: me(ravi), due: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10) });
  const told = nextEvent<FollowUp>(priya, 'meet.followup', () => true, 8000);
  await priya.request('room.end', { roomId: room.id });
  const f = await told;
  assert.equal(f.needed, true);
  assert.ok(f.reasons.some((r) => /action point/.test(r)));
  await assert.rejects(ravi.request('meet.followup', { occurrenceId: room.occurrenceId! }), /organiser/);
  const plan = await priya.request('meet.followup', { occurrenceId: room.occurrenceId! });
  const made = await priya.request('meet.followup.create', { occurrenceId: room.occurrenceId!, title: plan.title, startAt: plan.startAt, endAt: plan.endAt, attendees: plan.participants.map((p) => p.userId).filter((x): x is string => !!x), agenda: plan.agenda, mode: 'new' });
  assert.ok(made.eventId);
  assert.equal(made.convId, ev.convId, 'the follow-up is held in the same thread');
  const created = await ravi.request('cal.get', { eventId: made.eventId! }) as CalEvent;
  assert.ok(created.attendees.some((a) => a.userId === me(ravi)));
  assert.match(created.description ?? '', /Follow-up of Utilities review/);
  const agenda = await priya.request('agenda.get', { convId: ev.convId! });
  assert.ok(agenda.items.some((i) => /Open action points/.test(i.text)));
  assert.equal((await priya.request('meet.followup', { occurrenceId: room.occurrenceId! })).state, 'created');
});
