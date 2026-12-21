// Guests from before the guest rules are put right once, at the first start; a deleted Space comes back with its
// guests' places on its meetings; old recaps keep who was invited; and a role changes whole or not at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIdentity } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { Hub } from '../src/hub.ts';
import { office, until, me, send, cleanups } from './office.ts';

const HOUR = 3600_000;
const WEEK = 7 * 24 * HOUR;
type Seen = HubClient & { seen: Array<[string, any]> };
const listen = (c: HubClient): Seen => { const s = c as Seen; s.seen = []; s.on('event', (n: string, d: unknown) => s.seen.push([n, d])); return s; };
const again = async (dataDir: string) => {
  const hub = new Hub({ dataDir, port: 0, host: '127.0.0.1', discoveryPort: false, updates: false, holidaySeed: false });
  await hub.start();
  cleanups.push(() => stop(hub));
  return hub;
};
/** Stopped here, and not once more when the test file ends. */
const stopped = new Set<Hub>();
async function stop(hub: Hub): Promise<void> { if (stopped.has(hub)) return; stopped.add(hub); await hub.stop(); hub.stop = async () => {}; }
const everyone = (hub: Hub) => (hub.store.db.prepare('SELECT id FROM conversations WHERE everyone = 1').get() as { id: string }).id;
const audited = (hub: Hub) => hub.store.auditTrail(1000).filter((a) => a.action === 'guest.leftOfficeSpaces');

async function invited(o: Awaited<ReturnType<typeof office>>, convId: string, name = 'Ana Client') {
  const { code } = await o.priya.request('guests.inviteToSpace', { convId, name, days: 7 });
  const g = new HubClient({ identity: createIdentity(), account: { username: name.split(' ')[0].toLowerCase(), domain: 'CLIENTCO', displayName: name, hostname: 'GUEST-PC' } });
  cleanups.push(() => g.disconnect());
  g.setInvite(code);
  g.connect({ host: '127.0.0.1', port: o.hub.port, fp: o.hub.fingerprint });
  await until(g, (s) => s.kind === 'ready');
  return listen(g);
}

test('people an older version made guests leave the Office Space and open Spaces at the first start, once; staff keep everything', async () => {
  const o = await office();
  const { hub, owner, priya, ravi, dir } = o;
  const space = (name: string, more: object = {}) => priya.request('conv.create', { kind: 'space', name, ...more });
  const joined = await space('Open, joined');
  await ravi.request('conv.join', { convId: joined.id });
  const put = await space('Open, put in');
  await priya.request('conv.addMembers', { convId: put.id, userIds: [me(ravi)] });
  const founding = await space('Open, from the start', { members: [me(ravi)] });
  const closed = await space('Private', { private: true, members: [me(ravi)] });
  const dm = await ravi.request('conv.create', { kind: 'direct', members: [me(priya)] });
  const welcome = await space('Open, with a client');
  const ana = await invited(o, welcome.id);
  await owner.request('conv.join', { convId: joined.id });
  const startAt = Date.now() + HOUR;
  const ev = await priya.request('cal.create', { title: 'Weekly', startAt, endAt: startAt + HOUR, convId: joined.id });
  await ravi.request('cal.respond', { eventId: ev.id, response: 'yes' });
  const r = me(ravi); const a = me(ana); const all = everyone(hub);

  // as the version before left it: only the role changed, and a client account was let into the Office Space
  hub.store.db.prepare("UPDATE users SET role = 'guest' WHERE id = ?").run(r);
  hub.store.db.prepare("UPDATE users SET guest_kind = 'client' WHERE id = ?").run(a);
  hub.store.db.prepare('INSERT INTO conv_members (conv_id, user_id, joined_at) VALUES (?, ?, ?)').run(all, a, Date.now());
  hub.store.db.prepare("DELETE FROM meta WHERE key = 'guests_settled'").run();
  const staffRows = (h: Hub) => ['conv_members', 'event_attendees'].map((t) => h.store.db.prepare(`SELECT * FROM ${t} WHERE user_id IN (SELECT id FROM users WHERE role NOT IN ('guest', 'bot')) ORDER BY 1, 2`).all());
  const before = staffRows(hub);
  const messages = (h: Hub) => (h.store.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n;
  const said = messages(hub);
  for (const c of [owner, priya, ravi, ana]) c.disconnect();
  await stop(hub);

  const second = await again(dir);
  assert.deepEqual([all, joined.id, put.id, founding.id, closed.id, dm.id].map((c) => second.messaging.isMember(c, r)), [false, false, true, true, true, true]);
  assert.deepEqual([all, welcome.id].map((c) => second.messaging.isMember(c, a)), [false, true], 'a client too, who keeps what they were invited to');
  assert.deepEqual(staffRows(second), before, 'nothing of the staff changed');
  assert.equal(messages(second), said, 'and no Space was written into');
  assert.equal(second.messaging.wasTakenOut(all, r), true, 'what was held there is closed to them');
  assert.ok(!(second.store.db.prepare('SELECT user_id FROM event_attendees WHERE event_id = ?').all(ev.id) as Array<{ user_id: string }>).some((x) => x.user_id === r));
  const log = audited(second);
  assert.deepEqual(log.map((x) => x.target).sort(), [r, a].sort());
  const d = log.find((x) => x.target === r)!.detail as { spaces: Array<{ id: string; name: string }>; meetings: Array<{ id: string }> };
  assert.deepEqual(d.spaces.map((s) => s.id).sort(), [all, joined.id].sort());
  assert.ok(d.spaces.some((s) => s.name === 'Open, joined'));
  assert.deepEqual(d.meetings.map((m) => m.id), [ev.id]);
  // put back on purpose: the next start leaves that alone
  second.store.db.prepare('INSERT INTO conv_members (conv_id, user_id, joined_at) VALUES (?, ?, ?)').run(joined.id, r, Date.now());
  await stop(second);
  const third = await again(dir);
  assert.equal(third.messaging.isMember(joined.id, r), true);
  assert.equal(audited(third).length, 2);
  assert.deepEqual(staffRows(third), before);
  await stop(third);
});

test('on an empty or clean database the first start changes nothing; one that fails is tried again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexmsg-'));
  let hub = await again(dir);
  assert.deepEqual(audited(hub), []);
  assert.ok(hub.store.db.prepare("SELECT 1 FROM meta WHERE key = 'guests_settled'").get());
  await stop(hub);

  const o = await office();
  o.hub.store.db.prepare("UPDATE users SET role = 'guest' WHERE id = ?").run(me(o.ravi));
  o.hub.store.db.prepare("DELETE FROM meta WHERE key = 'guests_settled'").run();
  o.hub.store.db.exec("CREATE TRIGGER no_audit BEFORE INSERT ON audit WHEN NEW.action = 'guest.leftOfficeSpaces' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  const r = me(o.ravi);
  for (const c of [o.owner, o.priya, o.ravi]) c.disconnect();
  await stop(o.hub);
  hub = await again(o.dir);
  assert.equal(hub.messaging.isMember(everyone(hub), r), true, 'none of it was done');
  hub.store.db.exec('DROP TRIGGER no_audit');
  await stop(hub);
  hub = await again(o.dir);
  assert.equal(hub.messaging.isMember(everyone(hub), r), false);
  assert.equal(audited(hub).length, 1);
  await stop(hub);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a deleted Space hides its meetings from its guests, and brings their places and answers back when restored', async () => {
  const o = await office();
  const { priya, ravi } = o;
  const space = await priya.request('conv.create', { kind: 'space', name: 'Shared', private: true, members: [me(ravi)] });
  const g = await invited(o, space.id);
  const leaver = await invited(o, space.id, 'Ben Client');
  const startAt = Date.now() + HOUR;
  const at = { startAt, endAt: startAt + HOUR };
  const answered = await priya.request('cal.create', { title: 'Answered', ...at, convId: space.id });
  await g.request('cal.respond', { eventId: answered.id, response: 'yes' });
  await leaver.request('cal.respond', { eventId: answered.id, response: 'yes' });
  await ravi.request('cal.respond', { eventId: answered.id, response: 'maybe' });
  const named = await priya.request('cal.create', { title: 'Named', ...at, convId: space.id, attendees: [me(g)] });
  await g.request('cal.respond', { eventId: named.id, response: 'no' });
  const own = await priya.request('cal.create', { title: 'Own thread', ...at, attendees: [me(g), me(ravi)], online: true });
  await g.request('cal.respond', { eventId: own.id, response: 'maybe' });
  const thread = (await priya.request('cal.get', { eventId: own.id })).convId!;
  const ben = me(leaver);
  const was = async () => Promise.all([answered, named, own].map(async (e) => (await priya.request('cal.get', { eventId: e.id })).attendees.map((x) => `${x.userId}:${x.response}`).filter((x) => !x.startsWith(ben)).sort()));
  const before = await was();

  g.seen.length = 0;
  await priya.request('conv.delete', { convId: space.id });
  await priya.request('conv.delete', { convId: thread });
  await priya.request('guests.end', { userId: ben, convId: space.id });
  for (const e of [answered, named, own]) await assert.rejects(g.request('cal.get', { eventId: e.id }), /not found/, e.title);
  assert.deepEqual(await g.request('cal.list', { from: startAt - HOUR, to: startAt + 2 * HOUR }), []);
  assert.deepEqual([...new Set(g.seen.filter(([n]) => n === 'cal.removed').map(([, d]) => d.eventId))].sort(), [answered.id, named.id, own.id].sort());
  g.seen.length = 0;
  await ravi.request('cal.respond', { eventId: answered.id, response: 'maybe' });
  await g.request('ping');
  assert.deepEqual(g.seen.filter(([n]) => n.startsWith('cal.')), [], 'nothing of it while it is deleted');

  await priya.request('conv.restore', { convId: space.id });
  await priya.request('conv.restore', { convId: thread });
  assert.deepEqual(await was(), before);
  assert.equal((await g.request('cal.list', { from: startAt - HOUR, to: startAt + 2 * HOUR })).length, 3);
  assert.ok(!(await priya.request('cal.get', { eventId: answered.id })).attendees.some((x) => x.userId === ben), 'not the one whose access ended meanwhile');
});

test('recaps and past meetings keep a guest who was invited and did not come, after they are taken out; the guest sees neither', async () => {
  const o = await office();
  const { hub, priya, ravi } = o;
  const space = await priya.request('conv.create', { kind: 'space', name: 'Shared', private: true, members: [me(ravi)] });
  const other = await priya.request('conv.create', { kind: 'space', name: 'Second', private: true });
  const g = await invited(o, space.id);
  const ana = me(g);
  await priya.request('conv.addMembers', { convId: other.id, userIds: [ana] }); // still a guest of the office afterwards
  const now = Date.now();
  const make = async (title: string, recurrence: 'none' | 'weekly') => {
    const ev = await priya.request('cal.create', { title, startAt: now + HOUR, endAt: now + 2 * HOUR, convId: space.id, recurrence });
    await g.request('cal.respond', { eventId: ev.id, response: 'yes' });
    return ev;
  };
  const once = await make('Once', 'none');
  const weekly = await make('Every week', 'weekly');
  const held = async (eventId: string, startedAt: number) => {
    const room = await priya.request('room.start', { convId: space.id, video: false });
    const occ = (await priya.request('room.list', undefined)).find((x) => x.id === room.id)!.occurrenceId!;
    await priya.request('room.end', { roomId: room.id });
    hub.store.db.prepare('UPDATE meet_occurrences SET event_id = ?, started_at = ?, ended_at = ?, last_at = ?, slot_start = NULL WHERE id = ?').run(eventId, startedAt, startedAt + HOUR, startedAt + HOUR, occ);
    return occ;
  };
  hub.store.db.prepare('UPDATE events SET start_at = ?, end_at = ? WHERE id IN (?, ?)').run(now - WEEK, now - WEEK + HOUR, once.id, weekly.id);
  const first = await held(once.id, now - WEEK);
  const past = await held(weekly.id, now - WEEK);
  await priya.request('guests.end', { userId: ana, convId: space.id });
  const later = await held(weekly.id, Date.now() + 1000);

  const absent = async (occurrenceId: string) => (await priya.request('meet.recap', { occurrenceId })).absent.includes(ana);
  assert.equal(new Set([first, past, later]).size, 3);
  assert.deepEqual([await absent(first), await absent(past), await absent(later)], [true, true, false]);
  const listed = async (eventId: string) => (await priya.request('cal.get', { eventId })).attendees.some((x) => x.userId === ana);
  assert.equal(await listed(once.id), true, 'the meeting that is over shows who was on it');
  assert.equal(await listed(weekly.id), false, 'one still going on does not');
  const out = hub.store.userById(ana)!;
  for (const id of [once.id, weekly.id]) assert.throws(() => hub.calendar.handle('cal.get', out, { eventId: id }), /not found/);
  assert.deepEqual(hub.calendar.handle('cal.list', out, { from: now - 2 * WEEK, to: now + 2 * WEEK }), []);
  // the organiser moves the old meeting to next week with the list the app showed: that invites no one who was taken off
  const shown = await priya.request('cal.get', { eventId: once.id });
  const moved = await priya.request('cal.update', { eventId: once.id, startAt: now + WEEK, endAt: now + WEEK + HOUR, attendees: shown.attendees.map((x) => x.userId) });
  assert.ok(!moved.attendees.some((x) => x.userId === ana));
});

test('a role change that fails half-way changes nothing, tells no one, and works when asked again', async () => {
  const { hub, owner, priya, ravi } = await office();
  const s = await priya.request('conv.create', { kind: 'space', name: 'Open' });
  await ravi.request('conv.join', { convId: s.id });
  const startAt = Date.now() + HOUR;
  const ev = await priya.request('cal.create', { title: 'Weekly', startAt, endAt: startAt + HOUR, convId: s.id });
  await ravi.request('cal.respond', { eventId: ev.id, response: 'yes' });
  await ravi.request('ping'); await priya.request('ping');
  const r = listen(ravi); const p = listen(priya); const all = everyone(hub);
  const roleLog = () => hub.store.auditTrail(1000).filter((a) => a.action === 'user.role').length;
  const was = roleLog();
  hub.store.db.exec("CREATE TRIGGER broken BEFORE DELETE ON event_attendees BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  await assert.rejects(owner.request('admin.setRole', { userId: me(ravi), role: 'guest' }));
  await ravi.request('ping'); await priya.request('ping');
  assert.equal(hub.store.userById(me(ravi))!.role, 'member');
  assert.equal(hub.store.isGuest(me(ravi)), false);
  assert.deepEqual([all, s.id].map((c) => hub.messaging.isMember(c, me(ravi))), [true, true]);
  assert.equal(roleLog(), was);
  assert.deepEqual([...r.seen, ...p.seen].map(([n]) => n).filter((n) => /^(conv\.|cal\.|user\.|msg\.)/.test(n)), []);
  hub.store.db.exec('DROP TRIGGER broken');
  await owner.request('admin.setRole', { userId: me(ravi), role: 'guest' });
  assert.equal(hub.store.isGuest(me(ravi)), true);
  assert.deepEqual([all, s.id].map((c) => hub.messaging.isMember(c, me(ravi))), [false, false]);
  await ravi.request('ping');
  assert.deepEqual(r.seen.filter(([n]) => n === 'conv.removed').map(([, d]) => d.convId).sort(), [all, s.id].sort());
  // and back: a failure there leaves the guest a guest
  hub.store.db.exec("CREATE TRIGGER broken BEFORE INSERT ON conv_members BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  await assert.rejects(owner.request('admin.setRole', { userId: me(ravi), role: 'member' }));
  assert.equal(hub.store.userById(me(ravi))!.role, 'guest');
  hub.store.db.exec('DROP TRIGGER broken');
  await owner.request('admin.setRole', { userId: me(ravi), role: 'member' });
  assert.equal(hub.messaging.isMember(all, me(ravi)), true);
  await send(ravi, all, 'back in the office');
});

test('an open Space deleted before someone was made a guest comes back without them; a guest invited to it comes back', async () => {
  const o = await office();
  const { hub, owner, priya, ravi } = o;
  const s = await priya.request('conv.create', { kind: 'space', name: 'Open' });
  await ravi.request('conv.join', { convId: s.id });
  const ana = await invited(o, s.id);
  await priya.request('conv.delete', { convId: s.id });
  await owner.request('admin.setRole', { userId: me(ravi), role: 'guest' });
  await priya.request('conv.restore', { convId: s.id });
  assert.deepEqual([priya, ravi, ana].map((c) => hub.messaging.isMember(s.id, me(c))), [true, false, true]);
});
