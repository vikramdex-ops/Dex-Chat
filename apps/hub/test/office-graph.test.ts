// The office graph: one question finds the meetings, lines, messages, decisions, action points
// and people on a subject, in time order, with what slipped and what is open; nothing the asker
// may not read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalEvent, DecisionRecord, MeetRecap, MeetingInfo, RoomInfo } from '@dex/core';
import { cleanups, me, office, send } from './office.ts';

test.after(async () => { for (const c of cleanups.splice(0)) await c(); });
const HOUR = 3600_000;

test('everything on "FST isometric submission", and nothing from elsewhere', async () => {
  const o = await office();
  const { priya, ravi, owner } = o;
  const start = Date.now() + 10 * 60_000;
  const ev = await priya.request('cal.create', { title: 'FST isometrics', startAt: start, endAt: start + HOUR, attendees: [me(ravi)], online: true }) as CalEvent;
  const m = await priya.request('meet.event', { eventId: ev.id }) as MeetingInfo;
  const room = (await priya.request('meet.join', { id: m.id }) as { room: RoomInfo }).room;
  await ravi.request('meet.join', { id: m.id });
  const raviDevice = (await priya.request('room.list') as RoomInfo[]).find((r) => r.id === room.id)!.participants.find((p) => p.userId === me(ravi))!.deviceId;
  await priya.request('room.media', { roomId: room.id, muted: false, camera: false, screen: false, stt: true });
  const t = Date.now() - 60_000;
  await priya.request('room.heard', { roomId: room.id, lines: [
    { at: t, endAt: t + 4000, text: 'The FST isometric submission keeps going out with the wrong revision.' },
    { deviceId: raviDevice, at: t + 5000, endAt: t + 9000, text: 'We agreed to submit FST isometrics through the client portal with a transmittal.' },
    { at: t + 10_000, endAt: t + 14_000, text: 'The cooling water header is a separate matter.' },
  ] });
  // an action point about it, already late, whose date was moved
  const msg = await send(priya, ev.convId!, 'Ravi to update the FST isometric submission procedure');
  const ap = await priya.request('ap.create', { messageId: msg.id, ownerId: me(ravi), due: '2026-01-05' });
  await priya.request('ap.update', { id: ap.id, due: '2026-01-09' });
  await send(ravi, ev.convId!, 'Client confirmed the FST isometric submission portal account is ready');
  await priya.request('room.end', { roomId: room.id });
  let recap: MeetRecap | null = null;
  for (let i = 0; i < 100; i++) { recap = await priya.request('meet.recap', { occurrenceId: room.occurrenceId! }) as MeetRecap; if (recap.decisionDrafts?.length) break; await new Promise((r) => setTimeout(r, 30)); }
  const draft = recap!.decisionDrafts!.find((d) => /portal/i.test(d.statement))!;
  const dec = await priya.request('dec.record', { draftId: draft.id, statement: draft.statement, actionIds: [ap.id] }) as DecisionRecord;
  // a private thread elsewhere that mentions it: Ravi is not in it
  const secret = await owner.request('conv.create', { kind: 'space', name: 'Board', private: true, members: [me(priya)] }) as { id: string };
  await send(owner, secret.id, 'FST isometric submission budget is confidential');
  assert.ok((await priya.request('graph.ask', { q: 'FST isometric submission' })).messages.some((x) => /confidential/.test(x.text)), 'a member of the private thread finds it');

  const d = await ravi.request('graph.ask', { q: 'FST isometric submission' });
  assert.equal(d.meetings.length, 1);
  assert.ok(d.meetings[0].hits.some((h) => /wrong revision/.test(h.text)));
  assert.ok(!d.meetings[0].hits.some((h) => /cooling water/.test(h.text)), 'lines about something else are left out');
  assert.ok(d.decisions.some((x) => x.id === dec.id));
  const a = d.actions.find((x) => x.id === ap.id)!;
  assert.equal(a.overdue, true);
  assert.equal(a.dueMoved, 1);
  assert.ok(d.delays.some((x) => x.id === ap.id));
  assert.ok(d.unresolved.some((x) => x.kind === 'action'));
  assert.ok(d.messages.some((x) => /portal account is ready/.test(x.text)));
  assert.ok(!d.messages.some((x) => /confidential/.test(x.text)), 'a thread Ravi is not in stays out');
  assert.ok(d.people.some((p) => p.userId === me(priya)) && d.people.some((p) => p.userId === me(ravi)));
  assert.ok(d.latest && d.latest.text.includes(dec.ref));
  assert.ok(d.timeline.length >= 4);
  assert.deepEqual([...d.timeline].map((e) => e.at), [...d.timeline].map((e) => e.at).sort((x, y) => x - y));
  assert.equal(d.canAnswer, false, 'no model on a test hub');
  // an empty question finds nothing
  assert.equal((await ravi.request('graph.ask', { q: 'the' })).meetings.length, 0);
});
