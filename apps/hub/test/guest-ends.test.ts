// What stays open to a guest after they are taken out of a conversation, and what happens when a role
// changes between guest and staff: nothing of a conversation outlives the guest's place in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIdentity } from '@dex/core';
import type { Message } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { office, until, me, send, nextEvent, cleanups } from './office.ts';

type Guest = HubClient & { seen: Array<[string, any]> };
const HOUR = 3600_000;

/** An office with a guest in two of Priya's Spaces. */
async function withGuest() {
  const o = await office();
  const space = await o.priya.request('conv.create', { kind: 'space', name: 'Shared', private: true });
  const other = await o.priya.request('conv.create', { kind: 'space', name: 'Second', private: true });
  const { code } = await o.priya.request('guests.inviteToSpace', { convId: space.id, name: 'Ana Client', days: 7 });
  const g = new HubClient({ identity: createIdentity(), account: { username: 'ana', domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ANA-LAPTOP' } }) as Guest;
  cleanups.push(() => g.disconnect());
  g.seen = [];
  g.on('event', (n: string, d: unknown) => g.seen.push([n, d]));
  g.setInvite(code);
  g.connect({ host: '127.0.0.1', port: o.hub.port, fp: o.hub.fingerprint });
  await until(g, (s) => s.kind === 'ready');
  await o.priya.request('conv.addMembers', { convId: other.id, userIds: [me(g)] });
  const settle = async () => { for (const c of [o.owner, o.priya, o.ravi, g]) await c.request('ping'); await new Promise((r) => setTimeout(r, 60)); for (const c of [o.owner, o.priya, o.ravi, g]) await c.request('ping'); };
  const end = async (convId = space.id) => { await o.priya.request('guests.end', { userId: me(g), convId }); await settle(); };
  return { ...o, o, space, other, g, settle, end };
}

const names = (g: Guest) => g.seen.map(([n]) => n);

test('relay: a guest hears of the tracks of people who join a large Room after them', async () => {
  const { hub, g, settle } = await withGuest();
  const dev = g.session!.deviceId;
  const send = (hub.relay as any).host.deliverToDevice as (d: string, n: string, v: unknown) => void;
  send(dev, 'relay.producer', { roomId: 'r', producerId: 'p', userId: 'u', deviceId: 'd', kind: 'audio', source: 'mic' });
  send(dev, 'relay.producerClosed', { roomId: 'r', producerId: 'p' });
  send(dev, 'relay.reset', { roomId: 'r' });
  await settle();
  assert.deepEqual(names(g).filter((n) => n.startsWith('relay.')), ['relay.producer', 'relay.producerClosed', 'relay.reset']);
});

test('a Direct a guest was taken out of does not open again, nor give away its last message', async () => {
  const { priya, g, end } = await withGuest();
  const dm = await priya.request('conv.create', { kind: 'direct', members: [me(g)] });
  await send(priya, dm.id, 'hello');
  assert.equal((await g.request('conv.create', { kind: 'direct', members: [me(priya)] })).id, dm.id, 'while they are in it, it opens');
  await end(dm.id);
  await send(priya, dm.id, 'after the guest left');
  await assert.rejects(g.request('conv.create', { kind: 'direct', members: [me(priya)] }), /access to this conversation has ended/);
  // someone from the office finds it as before
  assert.equal((await priya.request('conv.create', { kind: 'direct', members: [me(g)] })).id, dm.id);
});

test('answering a meeting gives a guest nothing once they are out of its conversation', async () => {
  const { priya, g, space, end, settle } = await withGuest();
  const startAt = Date.now() + HOUR;
  const ev = await priya.request('cal.create', { title: 'Weekly', startAt, endAt: startAt + HOUR, convId: space.id, online: true });
  await g.request('cal.respond', { eventId: ev.id, response: 'yes' });
  g.seen.length = 0;
  await end();
  assert.ok(g.seen.some(([n, d]) => n === 'cal.removed' && d.eventId === ev.id), 'the meeting leaves their calendar');
  g.seen.length = 0;
  const now = await priya.request('cal.update', { eventId: ev.id, title: 'Weekly, changed' });
  await settle();
  assert.ok(!now.attendees.some((a) => a.userId === me(g)));
  assert.deepEqual(names(g).filter((n) => n.startsWith('cal.')), []);
  await assert.rejects(g.request('cal.get', { eventId: ev.id }), /not found/);
  await assert.rejects(g.request('meet.event', { eventId: ev.id }));
  assert.deepEqual(await g.request('cal.list', { from: startAt - HOUR, to: startAt + 2 * HOUR }), []);
});

test('a guest invited to the meeting by name keeps that invitation', async () => {
  const { priya, g, space, end } = await withGuest();
  const startAt = Date.now() + HOUR;
  const ev = await priya.request('cal.create', { title: 'Invited', startAt, endAt: startAt + HOUR, convId: space.id, attendees: [me(g)], online: true });
  await g.request('cal.respond', { eventId: ev.id, response: 'yes' });
  await end();
  assert.equal((await g.request('cal.get', { eventId: ev.id })).title, 'Invited');
});

test('taken out of a meeting\'s own thread, a guest is not put back when the organiser edits the meeting', async () => {
  const { hub, priya, g, end, settle } = await withGuest();
  const startAt = Date.now() + HOUR;
  const ev = await priya.request('cal.create', { title: 'Own thread', startAt, endAt: startAt + HOUR, attendees: [me(g)], online: true });
  const convId = (await priya.request('cal.get', { eventId: ev.id })).convId!;
  assert.ok(hub.messaging.isMember(convId, me(g)));
  await end(convId);
  await priya.request('cal.update', { eventId: ev.id, title: 'Own thread, changed' });
  await settle();
  assert.ok(!hub.messaging.isMember(convId, me(g)));
  await assert.rejects(g.request('cal.get', { eventId: ev.id }), /not found/);
});

test('removed by a Space\'s owner (Remove from Space), a guest loses its meetings as well', async () => {
  const { priya, g, space, settle } = await withGuest();
  const startAt = Date.now() + HOUR;
  const ev = await priya.request('cal.create', { title: 'Weekly', startAt, endAt: startAt + HOUR, convId: space.id });
  await g.request('cal.respond', { eventId: ev.id, response: 'yes' });
  await priya.request('conv.removeMember', { convId: space.id, userId: me(g) });
  await settle();
  await assert.rejects(g.request('cal.get', { eventId: ev.id }), /not found/);
});

test('a guest made a member keeps their account when the old guest date passes', async () => {
  const { hub, owner, g, settle, space } = await withGuest();
  const id = me(g);
  await owner.request('admin.setRole', { userId: id, role: 'member' });
  hub.store.db.prepare('UPDATE guest_grants SET until = 1 WHERE user_id = ?').run(id);
  hub.store.db.prepare('UPDATE guest_access SET until = 1 WHERE user_id = ?').run(id);
  hub.guests.tick();
  await settle();
  assert.equal(g.state.kind, 'ready');
  assert.ok(hub.store.devices().filter((d) => d.userId === id).every((d) => d.status === 'approved'));
  assert.ok(hub.messaging.isMember(space.id, id));
  await send(g, space.id, 'still here');
  // grants left from before this was put right do nothing to a member either
  hub.store.db.prepare(`INSERT INTO guest_grants (id, user_id, conv_id, kind, invite_id, invited_by, until, created_at) VALUES ('old', ?, ?, 'space', 'x', NULL, 1, 1)`).run(id, space.id);
  hub.guests.tick();
  await settle();
  assert.equal(g.state.kind, 'ready');
  assert.ok(hub.messaging.isMember(space.id, id));
  await send(g, space.id, 'and still');
});

test('a guest made a member gets the office at once: people, who is online, departments, policy, the Office Space', async () => {
  const { owner, ravi, g, settle } = await withGuest();
  await owner.request('admin.org.saveDepartment', { name: 'Stress' });
  await owner.request('admin.org.setProfile', { userId: me(ravi), phone: '9000000002' });
  g.seen.length = 0;
  await owner.request('admin.setRole', { userId: me(g), role: 'member' });
  await settle();
  assert.equal(g.session!.me.role, 'member');
  assert.equal(g.session!.users.find((u) => u.id === me(ravi))?.profile.phone, '9000000002');
  assert.ok(g.session!.online.includes(me(ravi)), 'a colleague they never shared a conversation with shows as online');
  const last = (n: string) => g.seen.filter(([x]) => x === n).at(-1)?.[1];
  assert.deepEqual(last('org.updated')?.departments.map((d: any) => d.name), ['Stress']);
  assert.ok('dlp' in (last('policy.updated') ?? {}), 'the whole policy');
  assert.ok((await g.request('conv.list')).some((c) => c.everyone));
});

test('someone made a guest leaves the Office Space and the open Spaces they merely joined, and their app forgets the office at once', async () => {
  const { owner, priya, ravi, settle } = await withGuest();
  const open = await priya.request('conv.create', { kind: 'space', name: 'Open to all', private: false });
  const added = await priya.request('conv.create', { kind: 'space', name: 'Added to', private: false });
  const started = await priya.request('conv.create', { kind: 'space', name: 'Started with', private: false, members: [me(ravi)] });
  const closed = await priya.request('conv.create', { kind: 'space', name: 'Closed', private: true, members: [me(ravi)] });
  await ravi.request('conv.join', { convId: open.id });
  await priya.request('conv.addMembers', { convId: added.id, userIds: [me(ravi)] });
  const seen: Array<[string, any]> = [];
  ravi.on('event', (n: string, d: unknown) => seen.push([n, d]));
  await owner.request('admin.setRole', { userId: me(ravi), role: 'guest' });
  await settle();
  assert.deepEqual((await ravi.request('conv.list')).filter((c) => c.kind === 'space').map((c) => c.name).sort(), ['Added to', 'Closed', 'Started with']);
  assert.ok(seen.some(([n, d]) => n === 'conv.removed' && d.convId === open.id));
  assert.ok(!ravi.session!.users.some((u) => u.displayName === 'Ana Client'), 'nobody they share nothing with');
  assert.equal(ravi.session!.users.find((u) => u.id === me(priya))?.account, '', 'colleagues as a guest sees them');
  const policy = seen.filter(([n]) => n === 'policy.updated').at(-1)?.[1];
  assert.ok(policy && !('dlp' in policy));
  assert.ok(seen.some(([n]) => n === 'org.updated'));
  void started; void closed;
});

test('a guest taken out of a Space during a call leaves the call', async () => {
  const { priya, g, space, end, settle } = await withGuest();
  const r = await priya.request('room.start', { convId: space.id, video: false });
  await g.request('room.join', { roomId: r.id });
  g.seen.length = 0;
  await end();
  assert.deepEqual(await g.request('room.list', undefined), []);
  assert.ok(names(g).some((n) => n === 'room.removed' || n === 'room.ended'), 'their app is told');
  g.seen.length = 0;
  await priya.request('room.chat', { roomId: r.id, text: 'among ourselves' });
  await settle();
  assert.deepEqual(names(g).filter((n) => n === 'room.chat'), []);
  await assert.rejects(g.request('room.join', { roomId: r.id }));
  assert.equal((await priya.request('room.list', undefined)).find((x) => x.id === r.id)?.participants.length, 1);
});

test('a recap gives a guest the meeting, not the office\'s decisions, suggestions or other meetings\' action points, and closes when they are taken out', async () => {
  const { hub, priya, g, space, end } = await withGuest();
  const hold = async () => {
    const r = await priya.request('room.start', { convId: space.id, video: false });
    await g.request('room.join', { roomId: r.id });
    const occ = (await g.request('room.list', undefined))[0].occurrenceId!;
    return { r, occ };
  };
  const one = await hold();
  await priya.request('ap.create', { messageId: (await send(priya, space.id, 'From the first meeting')).id });
  await priya.request('room.end', { roomId: one.r.id });
  // the next one is another occurrence, not the same meeting taken up again
  hub.store.db.prepare("UPDATE meet_occurrences SET ended_at = ended_at - 3600000, started_at = started_at - 7200000 WHERE id = ?").run(one.occ);
  const two = await hold();
  assert.notEqual(two.occ, one.occ);
  await priya.request('ap.create', { messageId: (await send(priya, space.id, 'From the second meeting')).id });
  await priya.request('dec.record', { occurrenceId: two.occ, statement: 'Revision C of the line is approved', status: 'approved' });
  assert.ok((await priya.request('meet.recap', { occurrenceId: two.occ })).decisionRecords?.length, 'the office sees the decision');
  const asked = await send(priya, space.id, 'Which route?');
  hub.store.db.prepare('INSERT INTO decisions (message_id, tree) VALUES (?, ?)').run(asked.id, JSON.stringify({ prompt: 'Which route?' }));
  assert.equal((await priya.request('meet.recap', { occurrenceId: two.occ })).decisions.length, 1, 'the office sees the poll');
  const rec = await g.request('meet.recap', { occurrenceId: two.occ });
  assert.deepEqual(rec.decisions, []);
  assert.deepEqual(rec.decisionRecords ?? [], []);
  assert.deepEqual(rec.decisionDrafts ?? [], []);
  assert.deepEqual(rec.suggestions ?? [], []);
  assert.ok((await priya.request('meet.recap', { occurrenceId: two.occ })).actions.some((a) => a.carried), 'the office sees what is still open from before');
  assert.deepEqual(rec.actions.map((a) => a.text), ['From the second meeting']);
  assert.ok(!JSON.stringify(rec).includes('Revision C of the line'));
  await end();
  for (const op of ['meet.recap', 'meet.recapChat', 'meet.transcript', 'meet.minutes', 'ap.list'] as const) {
    await assert.rejects(g.request(op, { occurrenceId: two.occ } as never), /./, op);
  }
});

test('an away notice tells a guest that the person is away and until when, not why or who stands in', async () => {
  const { priya, ravi, g } = await withGuest();
  const until = Date.now() + 24 * HOUR;
  await priya.request('me.update', { ooo: { until, message: 'In hospital', delegateId: me(ravi) } });
  const dm = await g.request('conv.create', { kind: 'direct', members: [me(priya)] });
  g.seen.length = 0;
  const told = nextEvent<Message>(g, 'msg.new', (m) => m.system?.kind === 'away');
  await send(g, dm.id, 'are you there?');
  const away = [(await told).system!, (await g.request('msg.list', { convId: dm.id })).messages.find((m) => m.system?.kind === 'away')!.system!];
  for (const s of away) { assert.deepEqual(s.users, [me(priya)]); assert.equal(s.name, undefined); assert.equal(s.until, until); }
  const own = (await priya.request('msg.list', { convId: dm.id })).messages.find((m) => m.system?.kind === 'away')!.system!;
  assert.equal(own.name, 'In hospital');
  assert.deepEqual(own.users, [me(priya), me(ravi)]);
  assert.ok(!JSON.stringify(g.seen).includes('In hospital'));
});

test('looking at a board together: a guest is told of the viewers they know, and is dropped when taken out', async () => {
  const { hub, priya, g, space, end, settle } = await withGuest();
  const b = await priya.request('board.create', { convId: space.id, name: 'Sketch' } as never) as { id: string };
  const surface = `board:${b.id}`;
  await priya.request('point.join', { surface });
  const s = await g.request('point.join', { surface });
  assert.equal(s.viewers.length, 2);
  await end();
  g.seen.length = 0;
  await priya.request('point.send', { surface, data: { x: 1 } });
  await settle();
  assert.deepEqual(names(g).filter((n) => n.startsWith('point.')), []);
  await assert.rejects(g.request('point.send', { surface, data: { x: 1 } }));
  // a file two groups look at: someone the guest shares nothing with is not named to them
  const ps = hub.pointers as any;
  ps.surfaces.set('file:AAAAAAAAAA', { id: 'file:AAAAAAAAAA', kind: 'file', target: 'AAAAAAAAAA', convId: null, presenter: 'STRANGER', enabled: true, viewers: new Map([['dev-x', 'STRANGER'], [g.session!.deviceId, me(g)]]) });
  g.seen.length = 0;
  ps.announce(ps.surfaces.get('file:AAAAAAAAAA'));
  await settle();
  assert.ok(g.seen.some(([n]) => n === 'point.session'));
  assert.ok(!JSON.stringify(g.seen).includes('STRANGER'));
});

test('a message keeps its writer\'s name for those who can read it after the writer has left the conversation', async () => {
  const { priya, ravi, g, space, settle } = await withGuest();
  await priya.request('conv.addMembers', { convId: space.id, userIds: [me(ravi)] });
  const old = await send(ravi, space.id, 'The nozzle is at 12,400') as Message;
  assert.equal(old.authorName, undefined, 'someone who is in it is named by the people list');
  const gone = nextEvent(g, 'conv.removed', () => true, 500).catch(() => null);
  await ravi.request('conv.leave', { convId: space.id });
  await gone; await settle();
  assert.ok(!g.session!.users.some((u) => u.id === me(ravi)), 'no entry in the people list');
  const view = (await g.request('msg.list', { convId: space.id })).messages.find((m) => m.id === old.id)!;
  assert.equal(view.authorName, 'Ravi');
  const conv = (await g.request('conv.list')).find((c) => c.id === space.id)!;
  assert.equal(conv.lastMessage?.authorName, 'Ravi');
  g.seen.length = 0;
  await priya.request('msg.react', { messageId: old.id, emoji: '\u{1F44D}', on: true });
  await settle();
  assert.equal(g.seen.find(([n, d]) => n === 'msg.updated' && d.id === old.id)?.[1].authorName, 'Ravi', 'an update keeps it');
});

test('user.left clears the person from who is in a Room or a meeting', async () => {
  const { priya, ravi, g, space, settle } = await withGuest();
  await priya.request('conv.addMembers', { convId: space.id, userIds: [me(ravi)] });
  await settle();
  g.session!.inRoom = [me(ravi)]; g.session!.inMeeting = [me(ravi)];
  await priya.request('conv.removeMember', { convId: space.id, userId: me(ravi) });
  await settle();
  assert.deepEqual([g.session!.inRoom, g.session!.inMeeting], [[], []]);
});

test('when all of a guest\'s access ends they come off the meetings still to come, however they were invited', async () => {
  const { hub, owner, priya, g, space, settle } = await withGuest();
  const id = me(g);
  const startAt = Date.now() + HOUR;
  const ev = await priya.request('cal.create', { title: 'Invited', startAt, endAt: startAt + HOUR, convId: space.id, attendees: [id] });
  await owner.request('admin.guests.end', { userId: id });
  await settle().catch(() => {});
  assert.ok(!(await priya.request('cal.get', { eventId: ev.id })).attendees.some((a) => a.userId === id));
  void hub;
});

test('two people from the office: leaving a Space changes nothing of their meetings, recaps or calls', async () => {
  const { priya, ravi, space, settle } = await withGuest();
  await priya.request('conv.addMembers', { convId: space.id, userIds: [me(ravi)] });
  const startAt = Date.now() + HOUR;
  const ev = await priya.request('cal.create', { title: 'Staff', startAt, endAt: startAt + HOUR, convId: space.id });
  await ravi.request('cal.respond', { eventId: ev.id, response: 'yes' });
  const r = await priya.request('room.start', { convId: space.id, video: false });
  await ravi.request('room.join', { roomId: r.id });
  const occ = (await ravi.request('room.list', undefined))[0].occurrenceId!;
  await ravi.request('conv.leave', { convId: space.id });
  await settle();
  assert.equal((await ravi.request('cal.get', { eventId: ev.id })).title, 'Staff');
  assert.equal((await priya.request('room.list', undefined)).find((x) => x.id === r.id)?.participants.length, 2);
  assert.equal((await ravi.request('meet.recap', { occurrenceId: occ })).occurrence.id, occ);
});

test('a guest who was only let into one meeting still reads its recap', async () => {
  const { o, hub, priya, g, other } = await withGuest();
  const s = await priya.request('conv.create', { kind: 'space', name: 'Not theirs', private: true, members: [me(o.ravi)] });
  const r = await priya.request('room.start', { convId: s.id, video: false });
  const occ = (await priya.request('room.list', undefined)).find((x) => x.id === r.id)!.occurrenceId!;
  const row = hub.store.db.prepare('SELECT * FROM meeting_attendance WHERE room_id = ?').get(r.id) as Record<string, string | number | null>;
  const mine = { ...row, user_id: me(g), name: 'Ana Client' } as Record<string, string | number | null>;
  delete mine.id; delete mine.seg;
  const keys = Object.keys(mine);
  hub.store.db.prepare(`INSERT INTO meeting_attendance (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => mine[k]));
  assert.equal((await g.request('meet.recap', { occurrenceId: occ })).occurrence.id, occ);
  void other;
});

test('a bot shared with a Space is closed to a guest taken out of it: their requests and what they were answering', async () => {
  const { hub, priya, g, space, end } = await withGuest();
  const made = await priya.request('botflow.make', { scope: 'space', spaceId: space.id, definition: {
    name: 'gate', title: 'Gate pass', description: 'Passes', steps: [{ id: 'why', label: 'Why', prompt: 'What for?', input: { kind: 'text' } }], finish: [],
    track: { ref: 'GP', stages: [{ id: 'go', label: 'On site', who: 'requester', prompt: 'On site', actions: [{ id: 'done', label: 'Back', to: 'end', stamp: 'BACK', tone: 'go' }] }] },
  } as never });
  await g.request('conv.create', { kind: 'direct', members: [made.botId] });
  const ask = async () => { await g.request('botflow.start', { flow: made.name }); return (await g.request('botflow.sessions'))[0]; };
  const first = await ask();
  await g.request('botflow.answer', { sessionId: first.id, stepId: 'why', value: 'Survey' });
  let itemId = '';
  for (let i = 0; i < 100 && !itemId; i++) {
    itemId = (hub.store.db.prepare('SELECT id FROM bot_items WHERE flow = ?').get(made.name) as { id: string } | undefined)?.id ?? '';
    if (!itemId) await new Promise((r) => setTimeout(r, 30));
  }
  assert.ok((await g.request('botflow.item', { itemId })).track);
  const second = await ask();
  await end();
  await assert.rejects(g.request('botflow.item', { itemId }), /not found/);
  await assert.rejects(g.request('botflow.act', { itemId, action: 'done' }), /not found/);
  await assert.rejects(g.request('botflow.answer', { sessionId: second.id, stepId: 'why', value: 'More' }), /not found/);
});
