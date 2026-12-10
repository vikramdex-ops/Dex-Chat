// A call in a Direct conversation that becomes a meeting written down: everyone else in it must
// agree, nothing from before the switch is kept, and a "no" leaves the call exactly as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Conversation, MeetRecap, MeetingInfo, RoomInfo } from '@dex/core';
import { cleanups, me, nextEvent, office } from './office.ts';

test.after(async () => { for (const c of cleanups.splice(0)) await c(); });

type Office = Awaited<ReturnType<typeof office>>;
const transcriptRows = (hub: Office['hub']) => (hub.store.db.prepare('SELECT COUNT(*) AS n FROM meet_transcript').get() as { n: number }).n;
const roomOf = async (c: Office['priya'], id: string) => (await c.request('room.list') as RoomInfo[]).find((r) => r.id === id)!;

/** Priya and Ravi in a call in their Direct conversation. */
async function directCall(o: Office): Promise<{ dm: Conversation; room: RoomInfo }> {
  const dm = await o.priya.request('conv.create', { kind: 'direct', members: [me(o.ravi)] }) as Conversation;
  const room = await o.priya.request('room.start', { convId: dm.id, video: false }) as RoomInfo;
  await o.ravi.request('room.join', { roomId: room.id });
  return { dm, room };
}

test('a Direct call becomes a meeting only when the other person agrees; nothing earlier is written; a third person comes in by its ID', async () => {
  const o = await office();
  const { hub, owner, priya, ravi } = o;
  const { dm, room } = await directCall(o);
  assert.ok(!room.transcribe, 'a Direct call is not written down');
  assert.equal(room.meetingKind, 'conversation');

  // before the switch: the hub keeps nothing a PC sends, and the call's chat is its own
  const early = Date.now();
  assert.equal((await priya.request('room.heard', { roomId: room.id, lines: [{ at: early, endAt: early + 1000, text: 'This was said before anyone agreed to be written down.' }] })).saved, 0);
  await priya.request('room.chat', { roomId: room.id, text: 'typed before the switch' });
  await assert.rejects(ravi.request('room.write.answer', { roomId: room.id, agree: true }), /Nobody is asking/);

  // Priya asks: Ravi sees who asks; asking is not consent
  const asked = nextEvent<RoomInfo>(ravi, 'room.updated', (r) => r.id === room.id && !!r.writeAsk);
  await priya.request('room.write.ask', { roomId: room.id });
  assert.equal((await asked).writeAsk?.by, me(priya));
  await assert.rejects(priya.request('room.write.answer', { roomId: room.id, agree: true }), /others in the call answer/);
  await assert.rejects(priya.request('room.write.ask', { roomId: room.id }), /asked already/);
  const waiting = await roomOf(priya, room.id);
  assert.ok(!waiting.transcribe && !waiting.writtenFrom && waiting.convId === dm.id, 'still a Direct call while the ask waits');
  assert.equal((await priya.request('room.heard', { roomId: room.id, lines: [{ at: Date.now(), endAt: Date.now(), text: 'Said while the ask was waiting.' }] })).saved, 0);

  // Ravi agrees: the same Room is an instant meeting, written down from now
  const priyaSees = nextEvent<RoomInfo>(priya, 'room.updated', (r) => r.id === room.id && !!r.writtenFrom);
  const now = await ravi.request('room.write.answer', { roomId: room.id, agree: true });
  const seen = await priyaSees;
  for (const r of [now, seen]) {
    assert.equal(r.id, room.id, 'the Room keeps its ID, so no connection drops');
    assert.equal(r.transcribe, true);
    assert.equal(r.meetingKind, 'instant');
    assert.ok(r.meetingId && r.occurrenceId && r.writtenFrom);
    assert.notEqual(r.convId, dm.id, 'it has its own Space');
    assert.ok(!r.writeAsk);
    assert.equal(r.participants.length, 2);
  }
  assert.notEqual(now.occurrenceId, room.occurrenceId, 'a new occurrence, which starts at the switch');
  assert.equal(now.hostId, me(priya));
  assert.deepEqual(now.coHosts, [me(ravi)]);
  assert.equal(transcriptRows(hub), 0, 'nothing was stored on the way');
  assert.ok(!(await priya.request('room.list') as RoomInfo[]).some((r) => r.convId === dm.id), 'the Direct conversation has no Room any more');
  assert.deepEqual(await priya.request('room.chatLog', { roomId: room.id }), [], 'the meeting chat starts empty');
  await assert.rejects(priya.request('room.write.ask', { roomId: room.id }), /already written down/);

  // a PC that sends a line from before the switch: dropped, whatever it says
  const from = now.writtenFrom!;
  const r1 = await priya.request('room.heard', { roomId: room.id, lines: [
    { at: from - 5000, endAt: from - 1000, text: 'This was said before the switch and must not be kept.' },
    { at: from - 1, endAt: from + 2000, text: 'This began just before the switch.' },
    { at: Date.now(), endAt: Date.now() + 10, text: 'From here on we are on the record about the cooling water header.' },
  ] });
  assert.equal(r1.saved, 1);

  // a third person: rung by the host, and they come in with the meeting's ID
  const m = await priya.request('meet.get', { id: now.meetingId! }) as MeetingInfo;
  assert.equal(m.live?.roomId, room.id, 'the meeting ID leads to this Room');
  const ring = nextEvent<{ room: RoomInfo }>(owner, 'room.ring', (d) => d.room.id === room.id);
  await priya.request('room.invite', { roomId: room.id, userIds: [me(owner)] });
  await ring;
  // the ID the Direct call showed before the switch (someone may have copied it then) leads to the same Room
  assert.notEqual(room.meetingId, now.meetingId);
  assert.equal((await owner.request('meet.get', { id: room.meetingId! }) as MeetingInfo).live?.roomId, room.id);
  const joined = await owner.request('meet.join', { id: now.meetingId! });
  assert.equal(joined.room?.id, room.id);
  assert.equal(joined.room?.participants.length, 3);
  assert.ok((await owner.request('conv.list') as Conversation[]).some((c) => c.id === now.convId), 'they are in the meeting\'s Space');
  assert.equal((await owner.request('room.heard', { roomId: room.id, lines: [{ at: Date.now(), endAt: Date.now(), text: 'Agreed, so we agreed to change the header to 10 inch.' }] })).saved, 1);
  await owner.request('room.chat', { roomId: room.id, text: 'typed in the meeting' });

  // the recap: three people, and only what came after the switch
  await priya.request('room.end', { roomId: room.id });
  const recap = await owner.request('meet.recap', { occurrenceId: now.occurrenceId! }) as MeetRecap;
  assert.deepEqual(recap.attendance.map((p) => p.userId).sort(), [me(owner), me(priya), me(ravi)].sort());
  assert.equal(recap.transcript?.total, 2);
  assert.ok(recap.transcript!.lines.every((l) => l.at >= from), 'every line is from after the switch');
  assert.ok(!JSON.stringify(recap).includes('before'), 'nothing said or typed before the switch is in the recap');
  assert.ok(recap.chat.lines.some((l) => l.text === 'typed in the meeting'));
  assert.ok(recap.minutes && !recap.minutes.empty, 'minutes are written from it like any meeting');
  assert.equal(recap.occurrence.startedAt, from);
  const rows = hub.store.db.prepare('SELECT at, text FROM meet_transcript').all() as Array<{ at: number; text: string }>;
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.at >= from));
  // the Direct side: its own occurrence has no transcript
  assert.equal((await priya.request('meet.transcript', { occurrenceId: room.occurrenceId! })).total, 0);
});

test('declined: the call stays a Direct call that is not written down, and both are told', async () => {
  const o = await office();
  const { hub, priya, ravi } = o;
  const { dm, room } = await directCall(o);
  const told = [nextEvent<{ roomId: string; by: string | null }>(priya, 'room.write.declined'), nextEvent<{ roomId: string; by: string | null }>(ravi, 'room.write.declined')];
  await priya.request('room.write.ask', { roomId: room.id });
  await ravi.request('room.write.answer', { roomId: room.id, agree: false });
  for (const t of await Promise.all(told)) assert.deepEqual(t, { roomId: room.id, by: me(ravi) });
  const after = await roomOf(ravi, room.id);
  assert.equal(after.convId, dm.id);
  assert.equal(after.occurrenceId, room.occurrenceId);
  assert.equal(after.meetingId, room.meetingId);
  assert.equal(after.meetingKind, room.meetingKind);
  assert.equal(after.hostId, room.hostId);
  assert.ok(!after.transcribe && !after.writtenFrom && !after.writeAsk);
  assert.equal(after.participants.length, 2);
  assert.equal((await priya.request('room.heard', { roomId: room.id, lines: [{ at: Date.now(), endAt: Date.now(), text: 'Still not written down.' }] })).saved, 0);
  assert.equal(transcriptRows(hub), 0);
  assert.equal((await priya.request('meet.recent', {}) as unknown[]).length, 0, 'no meeting was made');
  // the asker hanging up while an ask waits ends a one-to-one call as usual
  await priya.request('room.write.ask', { roomId: room.id });
  await priya.request('room.leave', { roomId: room.id });
  assert.ok(!(await ravi.request('room.list') as RoomInfo[]).some((r) => r.id === room.id));
});

test('a group Direct call: everyone in it must agree; when the office has writing off, or elsewhere, there is nothing to ask', async () => {
  const o = await office();
  const { owner, priya, ravi } = o;
  const group = await priya.request('conv.create', { kind: 'direct', members: [me(ravi), me(owner)] }) as Conversation;
  const room = await priya.request('room.start', { convId: group.id, video: false }) as RoomInfo;
  await assert.rejects(priya.request('room.write.ask', { roomId: room.id }), /someone else is in the call/);
  await ravi.request('room.join', { roomId: room.id });
  await owner.request('room.join', { roomId: room.id });

  await owner.request('admin.policy.set', { allowTranscription: false });
  await assert.rejects(priya.request('room.write.ask', { roomId: room.id }), /turned off/);
  await owner.request('admin.policy.set', { allowTranscription: true });

  await priya.request('room.write.ask', { roomId: room.id });
  const one = await ravi.request('room.write.answer', { roomId: room.id, agree: true });
  assert.deepEqual(one.writeAsk?.agreed, [me(ravi)]);
  assert.ok(!one.transcribe && !one.writtenFrom, 'one of two agreeing is not enough');
  const all = await owner.request('room.write.answer', { roomId: room.id, agree: true });
  assert.equal(all.transcribe, true);
  assert.equal(all.participants.length, 3);
  assert.deepEqual([...all.coHosts ?? []].sort(), [me(ravi), me(owner)].sort());
  await priya.request('room.end', { roomId: room.id });

  // a meeting from Meet is written down already: nothing to ask
  const m = await priya.request('meet.create', { title: 'Review', invite: [me(ravi)] }) as MeetingInfo;
  const meet = (await priya.request('meet.join', { id: m.id })).room!;
  await ravi.request('meet.join', { id: m.id });
  await assert.rejects(priya.request('room.write.ask', { roomId: meet.id }), /already written down/);
});
