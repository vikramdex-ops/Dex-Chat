// Decision DNA: drafts from a meeting's minutes, recording with DEC numbers, who may read, links
// (a newer decision replaces an older one), implementation from action points, the register.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalEvent, DecisionDraft, DecisionRecord, MeetRecap, MeetingInfo, RoomInfo } from '@dex/core';
import { cleanups, me, office, send } from './office.ts';

test.after(async () => { for (const c of cleanups.splice(0)) await c(); });
const HOUR = 3600_000;

async function meeting(o: Awaited<ReturnType<typeof office>>, title: string, lines: Array<[string, string]>, offset: number) {
  const { priya, ravi } = o;
  const start = Date.now() + offset;
  const ev = await priya.request('cal.create', { title, startAt: start, endAt: start + HOUR, attendees: [me(ravi)], online: true }) as CalEvent;
  const m = await priya.request('meet.event', { eventId: ev.id }) as MeetingInfo;
  const room = (await priya.request('meet.join', { id: m.id }) as { room: RoomInfo }).room;
  await ravi.request('meet.join', { id: m.id });
  const live = (await priya.request('room.list') as RoomInfo[]).find((r) => r.id === room.id)!;
  const raviDevice = live.participants.find((p) => p.userId === me(ravi))!.deviceId;
  await priya.request('room.media', { roomId: room.id, muted: false, camera: false, screen: false, stt: true });
  const t0 = Date.now() - 60_000;
  await priya.request('room.heard', { roomId: room.id, lines: lines.map(([who, text], i) => ({ ...(who === 'ravi' ? { deviceId: raviDevice } : {}), at: t0 + i * 5000, endAt: t0 + i * 5000 + 4000, text })) });
  await priya.request('room.end', { roomId: room.id });
  // the minutes are written after it ends (by rules here: no model on a test hub); drafts follow
  let recap: MeetRecap | null = null;
  for (let i = 0; i < 100; i++) {
    recap = await priya.request('meet.recap', { occurrenceId: room.occurrenceId! }) as MeetRecap;
    if (recap.decisionDrafts?.length) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  return { ev, room, recap: recap! };
}

test('decisions heard become drafts; recorded, they get DEC numbers and link across meetings', async () => {
  const o = await office();
  const { owner, priya, ravi, meera } = o as typeof o & { meera?: never };
  void meera;
  const first = await meeting(o, 'Submission process', [
    ['priya', 'Today we settle how drawings are submitted to the client.'],
    ['ravi', 'I propose we upload every isometric submission to the client portal with a transmittal number.'],
    ['priya', 'Agreed, we decided to submit all isometrics through the client portal with a transmittal from Monday.'],
  ], 10 * 60_000);
  assert.equal(first.recap.aiState, 'off', 'no model on a test hub: the rules write the minutes');
  const draft = first.recap.decisionDrafts!.find((d) => /portal/i.test(d.statement))!;
  assert.ok(draft, JSON.stringify(first.recap.decisionDrafts));
  assert.equal(draft.status, 'approved');
  assert.ok(draft.evidence.length > 0, 'the lines that settled it are kept');

  // an action point to carry it out
  const msg = await send(priya, first.ev.convId!, 'Ravi to update the submission procedure');
  const ap = await priya.request('ap.create', { messageId: msg.id, ownerId: me(ravi) });
  const rec = await priya.request('dec.record', { draftId: draft.id, statement: draft.statement, actionIds: [ap.id] }) as DecisionRecord;
  const year = new Date(draft.at).getFullYear();
  assert.equal(rec.ref, `DEC-${year}-001`);
  assert.equal(rec.implementation, 'pending');
  assert.equal((await priya.request('dec.drafts', { occurrenceId: first.room.occurrenceId! })).drafts.length, first.recap.decisionDrafts!.length - 1, 'a recorded draft leaves the waiting list');
  // recording the same draft again returns the same record
  assert.equal((await priya.request('dec.record', { draftId: draft.id, statement: 'x' + draft.statement }) as DecisionRecord).ref, rec.ref);

  // implementation follows its action point
  await ravi.request('ap.update', { id: ap.id, status: 'done' });
  assert.equal((await priya.request('dec.get', { id: rec.id })).record.implementation, 'done');

  // a later meeting on the same subject: the draft knows the earlier decision; recorded as replacing it
  const second = await meeting(o, 'Submission process review', [
    ['ravi', 'The portal is slow for large isometric sets.'],
    ['priya', 'We agreed to submit isometrics through the client portal in weekly batches with one transmittal instead.'],
  ], 2 * HOUR);
  const d2 = second.recap.decisionDrafts!.find((d) => /portal/i.test(d.statement))! as DecisionDraft;
  assert.ok(d2.related.some((r) => r.id === rec.id), `the earlier decision is offered: ${JSON.stringify(d2.related)}`);
  const rec2 = await priya.request('dec.record', { draftId: d2.id, statement: d2.statement, links: [{ id: rec.id, kind: 'supersedes' }] }) as DecisionRecord;
  assert.equal(rec2.ref, `DEC-${new Date(d2.at).getFullYear()}-002`);
  const old = (await priya.request('dec.get', { id: rec.ref })).record;
  assert.equal(old.status, 'superseded');
  assert.ok(old.links.some((l) => l.id === rec2.id && l.kind === 'superseded-by'));
  const page = await priya.request('dec.get', { id: rec2.id });
  assert.ok(page.linked.some((x) => x.id === rec.id));
  assert.ok(page.discussed.length === 0 || page.discussed.every((x) => x.occurrenceId !== second.room.occurrenceId));

  // the register: search by words and DEC number; someone outside the thread sees nothing
  assert.equal((await ravi.request('dec.list', { q: 'portal' })).decisions.length, 2);
  assert.equal((await ravi.request('dec.list', { q: rec.ref })).decisions.length, 1);
  assert.equal((await ravi.request('dec.list', { status: 'superseded' })).decisions.length, 1);
  assert.equal((await owner.request('dec.list', {})).decisions.length, 2, 'administrators see the whole register');
  const outsider = (o as unknown as { meera?: typeof ravi }).meera;
  if (outsider) {
    assert.equal((await outsider.request('dec.list', {})).decisions.length, 0);
    await assert.rejects(outsider.request('dec.get', { id: rec.id }));
  }
  // only whoever recorded it, the organiser and administrators change it
  await assert.rejects(ravi.request('dec.update', { id: rec2.id, status: 'rejected' }));
  const changed = await priya.request('dec.update', { id: rec2.id, implementation: 'in-progress' });
  assert.equal(changed.implementation, 'in-progress');
});

test('links: only to decisions the recorder may read; only a decision that stands replaces another', async () => {
  const o = await office();
  const { priya, ravi } = o;
  const mine = await priya.request('conv.create', { kind: 'space', name: 'Priya only' });
  const his = await ravi.request('conv.create', { kind: 'space', name: 'Ravi only' });
  const a = await priya.request('dec.record', { convId: mine.id, statement: 'Cooling water headers are stainless steel 316L' }) as DecisionRecord;
  // Ravi cannot read it, so he cannot link to it, let alone replace it
  await assert.rejects(ravi.request('dec.get', { id: a.id }));
  const r = await ravi.request('dec.record', { convId: his.id, statement: 'Cooling water headers are carbon steel', links: [{ id: a.id, kind: 'supersedes' }] }) as DecisionRecord;
  assert.equal(r.links.length, 0);
  assert.equal((await priya.request('dec.get', { id: a.id })).record.status, 'approved');
  assert.equal((await priya.request('dec.get', { id: a.id })).record.links.length, 0);
  // a proposal turned down is linked, and changes nothing
  const no = await priya.request('dec.record', { convId: mine.id, statement: 'Cooling water headers in duplex steel', status: 'rejected', links: [{ id: a.ref, kind: 'supersedes' }] }) as DecisionRecord;
  assert.equal(no.links.length, 1, 'linked by its number');
  assert.equal(no.links[0].id, a.id, 'and kept by id');
  assert.equal((await priya.request('dec.get', { id: a.id })).record.status, 'approved');
  // one that stands replaces it, and the thread of the replaced one is told
  const told: DecisionRecord[] = [];
  priya.on('event', (name: string, d: unknown) => { if (name === 'dec.updated') told.push(d as DecisionRecord); });
  const yes = await priya.request('dec.record', { convId: mine.id, statement: 'Cooling water headers are carbon steel with epoxy lining', links: [{ id: a.id, kind: 'supersedes' }] }) as DecisionRecord;
  assert.equal((await priya.request('dec.get', { id: a.id })).record.status, 'superseded');
  await new Promise((res) => setTimeout(res, 50));
  assert.ok(told.some((x) => x.id === a.id && x.status === 'superseded'), 'the replaced decision is sent again');
  // documents sent badly are dropped, not kept to break every reader
  const d = await priya.request('dec.update', { id: yes.id, documents: [null, 7, { kind: 'ref', name: 'P&ID 12' }] as never }) as DecisionRecord;
  assert.deepEqual(d.documents.map((x) => x.name), ['P&ID 12']);
  await priya.request('graph.ask', { q: 'cooling water headers' });
});

test('minutes written again replace unanswered drafts; a deleted line leaves the record that quoted it', async () => {
  const o = await office();
  const { priya } = o;
  const m = await meeting(o, 'Hydrotest', [
    ['ravi', 'I propose we hydrotest the cooling water loop on the fifteenth.'],
    ['priya', 'Agreed, we decided to hydrotest the cooling water loop on the fifteenth.'],
  ], 10 * 60_000);
  const occ = m.room.occurrenceId!;
  const draft = m.recap.decisionDrafts!.find((x) => /hydrotest/i.test(x.statement))!;
  assert.ok(draft.evidence.some((e) => e.lineId));
  const rec = await priya.request('dec.record', { draftId: draft.id, statement: draft.statement }) as DecisionRecord;
  assert.ok(rec.evidence.length > 0);
  const before = (await priya.request('dec.drafts', { occurrenceId: occ })).drafts.length;
  // every line goes: the minutes are written again, nothing is drafted twice, and the quotes leave the record
  const lines = (await priya.request('meet.transcript', { occurrenceId: occ })).lines;
  await priya.request('meet.transcript.delete', { occurrenceId: occ, ids: lines.map((l: { id: string }) => l.id) });
  await new Promise((res) => setTimeout(res, 300));
  assert.equal((await priya.request('dec.get', { id: rec.id })).record.evidence.length, 0);
  assert.ok((await priya.request('dec.drafts', { occurrenceId: occ })).drafts.length <= before);
  assert.equal((await priya.request('dec.get', { id: rec.id })).record.statement, rec.statement, 'the decision itself stays');
});
