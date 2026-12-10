// A guest's access is held per conversation: what an invite names and nothing else, each with its
// own end date and inviter; ending one leaves the others; time up is enforced by the hub's timer;
// notifications stop with it. And who may invite a guest or bring one into a Space.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createIdentity } from '@dex/core';
import type { Message } from '@dex/core';
import { HubClient } from '@dex/core/client';
import type { ClientState } from '@dex/core/client';
import { office, until, me, send, cleanups } from './office.ts';

after(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

type Office = Awaited<ReturnType<typeof office>>;
type Identity = ReturnType<typeof createIdentity>;
const DAY = 86400_000;

async function staff(o: Office, username: string): Promise<HubClient> {
  const { c, identity } = await o.join(username);
  await o.owner.request('admin.decide', { deviceId: identity.deviceId, approve: true });
  await until(c, (s) => s.kind === 'ready');
  return c;
}

/** Ana from the client's office, on a device (a new one unless given), holding an invite code. */
function guest(o: Office, code: string, identity: Identity = createIdentity()): HubClient {
  const g = new HubClient({ identity, account: { username: 'ana', domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ANA-LAPTOP' } });
  cleanups.push(() => g.disconnect());
  g.setInvite(code);
  g.connect({ host: '127.0.0.1', port: o.hub.port, fp: o.hub.fingerprint });
  return g;
}

const names = async (c: HubClient) => (await c.request('conv.list')).map((x) => x.name ?? 'direct').sort();
const system = async (c: HubClient, convId: string) => ((await c.request('msg.list', { convId })).messages as Message[]).filter((m) => m.system).map((m) => m.system!);
const reason = (c: HubClient) => (c.state as Extract<ClientState, { kind: 'rejected' }>).reason;

test('ending a guest takes them out of what that access covered; a later invite gives only its own Space', async () => {
  const o = await office();
  const { hub, priya, ravi } = o;
  const a = await priya.request('conv.create', { kind: 'space', name: 'Space A', private: true, members: [me(ravi)] });
  const b = await ravi.request('conv.create', { kind: 'space', name: 'Space B', private: true });
  const first = createIdentity();
  const ana = guest(o, (await priya.request('guests.inviteToSpace', { convId: a.id, name: 'Ana Client', email: 'ana@clientco.example', days: 90 })).code, first);
  await until(ana, (s) => s.kind === 'ready');
  const anaId = me(ana);
  await send(ana, a.id, 'Ana was here');
  const dm = await ana.request('conv.create', { kind: 'direct', members: [me(priya)] }); // a Direct she started with someone from A

  await priya.request('guests.end', { userId: anaId, convId: a.id });
  await until(ana, (s) => s.kind === 'rejected');
  assert.match(reason(ana), /guest access has ended/);

  // out of the Space and the Direct; what she wrote stays; the Space is told
  const spaceA = (await priya.request('conv.list')).find((c) => c.id === a.id)!;
  assert.ok(!spaceA.members.includes(anaId), 'an ended guest is not listed in the Space');
  assert.deepEqual((await priya.request('guests.forConv', { convId: a.id })).guests, []);
  assert.ok(!(await priya.request('conv.list')).find((c) => c.id === dm.id)!.members.includes(anaId));
  const msgs = (await priya.request('msg.list', { convId: a.id })).messages as Message[];
  assert.ok(msgs.some((m) => m.body === 'Ana was here'));
  const told = (await system(priya, a.id)).at(-1)!;
  assert.deepEqual([told.kind, told.why, told.users, told.name], ['removed', 'guestEnded', [anaId], 'Ana Client']);
  assert.equal((hub.store.db.prepare('SELECT COUNT(*) AS n FROM conv_members WHERE user_id = ?').get(anaId) as { n: number }).n, 0);

  // the same person, a new invite, to Space B, on a new device: a guest of its own (nothing says it is her)
  const again = guest(o, (await ravi.request('guests.inviteToSpace', { convId: b.id, name: 'Ana Client', email: 'ana@clientco.example', days: 7 })).code);
  await until(again, (s) => s.kind === 'ready');
  assert.notEqual(me(again), anaId);
  assert.deepEqual(await names(again), ['Space B'], 'only what this invite names: nothing from before');
  assert.deepEqual(again.session!.users.map((u) => u.displayName).sort(), ['Ana Client', 'Ravi']);
  await assert.rejects(again.request('msg.list', { convId: a.id }), /not found/);
  await assert.rejects(again.request('msg.list', { convId: dm.id }), /not found/);

  // and the device she had before: signed out when her access ended, it comes back only with an invite, to that invite's Space
  await ravi.request('guests.end', { userId: me(again), convId: b.id });
  await until(again, (s) => s.kind === 'rejected');
  const stale = guest(o, 'DEX-AAAAA-AAAAA', first);
  await until(stale, (s) => s.kind === 'rejected');
  assert.match(reason(stale), /not valid/);
  const c = await priya.request('conv.create', { kind: 'space', name: 'Space C', private: true });
  const back = guest(o, (await priya.request('guests.inviteToSpace', { convId: c.id, name: 'Ana Client', days: 7 })).code, first);
  await until(back, (s) => s.kind === 'ready');
  assert.deepEqual(await names(back), ['Space C']);
});

test('each access keeps its own end date and inviter; one running out leaves the other, on the hub\'s clock', async () => {
  const o = await office();
  const { hub, owner, priya, ravi } = o;
  const a = await priya.request('conv.create', { kind: 'space', name: 'Space A', private: true });
  const ana = guest(o, (await priya.request('guests.inviteToSpace', { convId: a.id, name: 'Ana Client', email: 'ana@clientco.example', days: 90 })).code);
  await until(ana, (s) => s.kind === 'ready');
  const anaId = me(ana);
  const before = (await priya.request('guests.forConv', { convId: a.id })).guests[0];
  assert.equal(before.invitedBy, me(priya));
  assert.ok(Math.abs(before.until! - (Date.now() + 90 * DAY)) < 60_000);

  // Ravi (who runs a group of his own) starts a one-to-one with her; that access is his, and here it runs 7 days
  await ravi.request('conv.create', { kind: 'space', name: 'Ravi runs this', private: true });
  const one = await ravi.request('conv.create', { kind: 'direct', members: [anaId] });
  hub.store.db.prepare('UPDATE guest_grants SET until = ? WHERE user_id = ? AND conv_id = ?').run(Date.now() + 7 * DAY, anaId, one.id);
  assert.deepEqual(await names(ana), ['Space A', 'direct']);

  // the 90 days in Space A are not shortened, and ending it is still Priya's: Ravi has only his one-to-one
  const inA = (await priya.request('guests.forConv', { convId: a.id })).guests[0];
  assert.deepEqual([inA.until, inA.invitedBy, inA.canEnd], [before.until, me(priya), true]);
  const mine = (await ravi.request('guests.mine')).guests;
  assert.equal(mine.length, 1);
  assert.ok(Math.abs(mine[0].until! - (Date.now() + 7 * DAY)) < 60_000);
  await assert.rejects(ravi.request('guests.end', { userId: anaId, convId: a.id }), /not found/);
  assert.equal((await owner.request('admin.guests.list')).find((g) => g.user.id === anaId)!.until, before.until, 'the Control room shows how long her longest access runs');

  // eight days on, the hub's timer ends the one-to-one: with nobody signing in, and without touching Space A
  hub.guests.tick(Date.now() + 8 * DAY);
  assert.deepEqual(await names(ana), ['Space A']);
  assert.equal(ana.state.kind, 'ready', 'still signed in: her access to Space A runs on');
  assert.deepEqual((await ravi.request('guests.mine')).guests, []);
  const dm = (await ravi.request('conv.list')).find((c) => c.kind === 'direct')!;
  assert.deepEqual(dm.members, [me(ravi)]);
  const told = (await system(ravi, dm.id)).at(-1)!;
  assert.deepEqual([told.kind, told.why, told.users], ['removed', 'guestExpired', [anaId]]);
  assert.equal((await priya.request('guests.forConv', { convId: a.id })).guests[0].until, before.until);

  // ninety-one days on: the last of it runs out, and she is out and signed out
  hub.guests.tick(Date.now() + 91 * DAY);
  await until(ana, (s) => s.kind === 'rejected');
  assert.ok(!(await priya.request('conv.list')).find((c) => c.id === a.id)!.members.includes(anaId));
});

test('restoring a deleted Space does not bring back a guest whose access has ended since', async () => {
  const o = await office();
  const { hub, priya, ravi } = o;
  const a = await priya.request('conv.create', { kind: 'space', name: 'Space A', private: true, members: [me(ravi)] });
  const b = await priya.request('conv.create', { kind: 'space', name: 'Space B', private: true });
  const ana = guest(o, (await priya.request('guests.inviteToSpace', { convId: a.id, name: 'Ana Client', days: 7 })).code);
  await until(ana, (s) => s.kind === 'ready');
  const anaId = me(ana);
  await priya.request('conv.addMembers', { convId: b.id, userIds: [anaId] });

  // deleted and restored while her access runs: she is back with it
  await priya.request('conv.delete', { convId: a.id });
  assert.ok((await priya.request('conv.restore', { convId: a.id })).members.includes(anaId));

  // deleted, her access to it ended meanwhile (in the Control room, the database says which), restored: she is not
  await priya.request('conv.delete', { convId: a.id });
  hub.store.db.prepare('UPDATE guest_grants SET until = ? WHERE user_id = ? AND conv_id = ?').run(Date.now() - 1000, anaId, a.id);
  hub.guests.tick();
  const back = await priya.request('conv.restore', { convId: a.id });
  assert.ok(!back.members.includes(anaId));
  assert.ok(back.members.includes(me(ravi)));
  assert.deepEqual(await names(ana), ['Space B'], 'and she keeps the Space her other access covers');
});

test('a guest whose access is over gets no more notifications', async () => {
  let pushed = 0;
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => { pushed++; res.writeHead(201).end(); }); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/push/ana`;
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const keys = { p256dh: Buffer.from(await crypto.subtle.exportKey('raw', ua.publicKey)).toString('base64url'), auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url') };
  const prefs = { notifyFor: 'all', showPreviews: true, quietFrom: null, quietTo: null, zone: 'Asia/Kolkata', silent: false } as never;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const subs = (hub: Office['hub'], userId: string) => (hub.store.db.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?').get(userId) as { n: number }).n;

  const o = await office({ webPush: { allowLocal: true } });
  const { hub, priya } = o;
  const a = await priya.request('conv.create', { kind: 'space', name: 'Space A', private: true });
  const b = await priya.request('conv.create', { kind: 'space', name: 'Space B', private: true });
  const identity = createIdentity();
  const ana = guest(o, (await priya.request('guests.inviteToSpace', { convId: a.id, name: 'Ana Client', days: 7 })).code, identity);
  await until(ana, (s) => s.kind === 'ready');
  const anaId = me(ana);
  await ana.request('push.subscribe', { endpoint, keys, prefs });
  await ana.request('push.active', { active: false });
  await send(priya, a.id, 'Drawing attached');
  for (let i = 0; i < 40 && pushed < 1; i++) await sleep(150);
  assert.equal(pushed, 1, 'while her access runs, her phone hears of a message');

  // a device that may no longer sign in gets nothing, even if nobody told the push list (checked when sending)
  hub.store.setDeviceStatus(identity.deviceId, 'revoked', null);
  await send(priya, a.id, 'Not for a removed device');
  await sleep(2200);
  assert.equal(pushed, 1);
  assert.equal(subs(hub, anaId), 0, 'and the subscription is dropped');

  // ending her access forgets the subscription and the notification token there and then
  hub.store.setDeviceStatus(identity.deviceId, 'approved', null);
  await ana.request('push.subscribe', { endpoint, keys, prefs });
  assert.equal(subs(hub, anaId), 1);
  await priya.request('guests.end', { userId: anaId });
  assert.equal(subs(hub, anaId), 0);
  assert.equal((hub.store.db.prepare('SELECT COUNT(*) AS n FROM notify_tokens WHERE user_id = ?').get(anaId) as { n: number }).n, 0);
  await send(priya, a.id, 'After her access ended');
  await sleep(2200);
  assert.equal(pushed, 1);
  void b;
});

test('who may invite a guest: administrators, a group\'s owner and admins, and people marked "May invite guests"; not other staff', async () => {
  const o = await office();
  const { hub, owner, priya, ravi } = o;
  const meera = await staff(o, 'meera');
  const arun = await staff(o, 'arun');
  // Priya owns the group, Ravi is its admin, Meera and Arun are plain members of it
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', private: true, members: [me(ravi), me(meera), me(arun), me(owner)] });
  await priya.request('conv.settings', { convId: sp.id, moderators: [me(ravi)] });
  const other = await priya.request('conv.create', { kind: 'space', name: 'Other group', private: true, members: [me(meera), me(arun)] });
  const toSpace = (c: HubClient, n: string) => c.request('guests.inviteToSpace', { convId: sp.id, name: n, days: 7 });
  const direct = (c: HubClient, n: string) => c.request('guests.inviteDirect', { userIds: [me(c)], name: n, days: 7 });

  // a guest already in the office, to try bringing into another group
  const ana = guest(o, (await toSpace(priya, 'Ana Client')).code);
  await until(ana, (s) => s.kind === 'ready');
  const add = (c: HubClient) => c.request('conv.addMembers', { convId: other.id, userIds: [me(ana)] });
  const out = async () => { await priya.request('guests.end', { userId: me(ana), convId: other.id }); };

  // the administrator, the group's owner and its admin: to the group and to a one-to-one
  for (const c of [owner, priya, ravi]) { await toSpace(c, 'A'); await direct(c, 'B'); assert.equal((await c.request('guests.can')).direct, true); }
  assert.equal((await priya.request('guests.forConv', { convId: sp.id })).canInvite, true);

  // a plain member: none of the three, and no entry offered
  assert.deepEqual(await meera.request('guests.can'), { direct: false, anySpace: false });
  assert.equal((await meera.request('guests.forConv', { convId: sp.id })).canInvite, false);
  assert.equal((await meera.request('guests.mine')).canInvite, false);
  await assert.rejects(toSpace(meera, 'C'), /Guests are invited by/);
  await assert.rejects(direct(meera, 'C'), /Guests are invited by/);
  await assert.rejects(add(meera), /Guests are invited by/);
  assert.ok(!(await priya.request('conv.list')).find((c) => c.id === other.id)!.members.includes(me(ana)));
  // nor a new group with the guest in it... which she would own: a group's owner may (the ruling), so that is allowed
  // an administrator and the group's owner bring an existing guest in; that is an access of its own, ended by itself
  await add(priya);
  assert.deepEqual((await priya.request('guests.forConv', { convId: other.id })).guests.map((g) => [g.userId, g.invitedBy]), [[me(ana), me(priya)]]);
  await out();
  assert.equal(ana.state.kind, 'ready', 'her invite to the first group still stands');
  assert.deepEqual(await names(ana), ['Pipe rack']);

  // "May invite guests", ticked by an administrator (management, a lead, a project engineer)
  await assert.rejects(priya.request('admin.setGuestInviter', { userId: me(meera), on: true }), /administrators/i);
  await assert.rejects(owner.request('admin.setGuestInviter', { userId: me(ana), on: true }), /from the office/);
  assert.equal((await owner.request('admin.setGuestInviter', { userId: me(meera), on: true })).guestInviter, true);
  assert.deepEqual(await meera.request('guests.can'), { direct: true, anySpace: true });
  await toSpace(meera, 'D'); await direct(meera, 'E'); await add(meera); await out();
  // taken away: refused again
  assert.equal((await owner.request('admin.setGuestInviter', { userId: me(meera), on: false })).guestInviter, undefined);
  await assert.rejects(toSpace(meera, 'F'), /Guests are invited by/);
  await assert.rejects(direct(meera, 'F'), /Guests are invited by/);
  await assert.rejects(add(meera), /Guests are invited by/);

  // the head of a department or team in the Directory holds it without a tick
  await assert.rejects(toSpace(arun, 'G'), /Guests are invited by/);
  await owner.request('admin.org.saveDepartment', { name: 'Piping', headId: me(arun) });
  await toSpace(arun, 'G'); await direct(arun, 'H'); await add(arun); await out();

  // the place for Dexterity One's roles (leads, project engineers, management), when the link carries them
  await owner.request('admin.setRole', { userId: me(ravi), role: 'member' });
  await priya.request('conv.settings', { convId: sp.id, moderators: [] });
  await assert.rejects(direct(ravi, 'I'), /Guests are invited by/);
  hub.guests.inviterFromOne = (userId) => userId === me(ravi);
  await direct(ravi, 'I'); await toSpace(ravi, 'J');
  hub.guests.inviterFromOne = null;

  // the office's switch off: administrators only, whoever else you are
  await owner.request('admin.policy.set', { spaceGuestInvites: false });
  for (const c of [priya, arun]) {
    await assert.rejects(toSpace(c, 'K'), /turned off guest invites/);
    await assert.rejects(direct(c, 'K'), /turned off guest invites/);
    await assert.rejects(add(c), /turned off guest invites/);
  }
  await toSpace(owner, 'K');
});

// ---------------------------------------------------------------------------------------------- re-check, 10 December 2026
function person(o: Office, username: string, code: string, identity: Identity = createIdentity()): HubClient {
  const g = new HubClient({ identity, account: { username, domain: 'CLIENTCO', displayName: `${username[0].toUpperCase()}${username.slice(1)} Client`, hostname: `${username}-LAPTOP` } });
  cleanups.push(() => g.disconnect());
  g.setInvite(code);
  g.connect({ host: '127.0.0.1', port: o.hub.port, fp: o.hub.fingerprint });
  return g;
}
const grants = (o: Office, userId: string) => o.hub.store.db.prepare('SELECT conv_id, kind, invite_id, invited_by, until, ended_at FROM guest_grants WHERE user_id = ? ORDER BY created_at').all(userId) as Array<{ conv_id: string; kind: string; invite_id: string | null; invited_by: string | null; until: number | null; ended_at: number | null }>;

test('every way of putting a guest into a conversation asks the same question: a plain member cannot, by any of them', async () => {
  const o = await office();
  const { owner, priya, ravi } = o;
  const meera = await staff(o, 'meera'); // a plain member: owns and runs no group
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', private: true, members: [me(meera)] });
  const ana = guest(o, (await priya.request('guests.inviteToSpace', { convId: sp.id, name: 'Ana Client', days: 30 })).code);
  await until(ana, (s) => s.kind === 'ready');
  const anaId = me(ana);
  const no = /Guests are invited by/;

  // a Direct, a group Direct, Add people
  await assert.rejects(meera.request('conv.create', { kind: 'direct', members: [anaId] }), no);
  await assert.rejects(meera.request('conv.create', { kind: 'direct', members: [anaId, me(ravi)] }), no);
  const hers = await owner.request('conv.create', { kind: 'space', name: 'Meera is in this', private: true, members: [me(meera)] });
  await assert.rejects(meera.request('conv.addMembers', { convId: hers.id, userIds: [anaId] }), no);
  assert.equal((await ana.request('conv.list')).length, 1, 'none of it happened');

  // with the office's switch off: nor a new Space with the guest in it, nor a group conversation turned into one
  const group = await owner.request('conv.create', { kind: 'direct', members: [anaId, me(meera)] }); // an administrator may
  await owner.request('admin.policy.set', { spaceGuestInvites: false });
  const off = /turned off guest invites/;
  await assert.rejects(meera.request('conv.create', { kind: 'direct', members: [anaId] }), off);
  await assert.rejects(meera.request('conv.create', { kind: 'space', name: 'Mine, with a guest', members: [anaId] }), off);
  await assert.rejects(meera.request('conv.toSpace', { convId: group.id, name: 'Was a group chat' }), off);
  assert.equal((await owner.request('conv.list')).find((c) => c.id === group.id)!.kind, 'direct');
  await assert.rejects(priya.request('conv.create', { kind: 'direct', members: [anaId] }), off, 'the owner of a group too, while it is off');
  await owner.request('admin.policy.set', { spaceGuestInvites: true });

  // someone who may (the owner of a group) starts a Direct with the guest: an access of its own, with an end
  const dm = await priya.request('conv.create', { kind: 'direct', members: [anaId] });
  const g = grants(o, anaId).find((x) => x.conv_id === dm.id)!;
  assert.deepEqual([g.kind, g.invited_by, g.ended_at], ['direct', me(priya), null]);
  assert.ok(g.until !== null && Math.abs(g.until - (Date.now() + 30 * DAY)) < 60_000);
  // a group conversation with a guest that becomes a Space keeps the guest's access, as a Space's
  await owner.request('conv.toSpace', { convId: group.id, name: 'Was a group chat' });
  assert.equal(grants(o, anaId).find((x) => x.conv_id === group.id)!.kind, 'space');
  assert.equal((await owner.request('guests.forConv', { convId: group.id })).guests[0].userId, anaId);
});

test('a guest whose access has ended is not put back by anyone, and no access is ever written without an end', async () => {
  const o = await office();
  const { hub, owner, priya, ravi } = o;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', private: true, members: [me(owner)] });
  const other = await owner.request('conv.create', { kind: 'space', name: 'Other', private: true });
  const identity = createIdentity();
  const ana = guest(o, (await priya.request('guests.inviteToSpace', { convId: sp.id, name: 'Ana Client', days: 30 })).code, identity);
  await until(ana, (s) => s.kind === 'ready');
  const anaId = me(ana);
  await priya.request('guests.end', { userId: anaId, convId: sp.id });
  await until(ana, (s) => s.kind === 'rejected');
  // even if she were still listed (a device left approved), an administrator cannot add her or write to her
  hub.store.setDeviceStatus(identity.deviceId, 'approved', null);
  assert.ok(hub.store.activeUsers().some((u) => u.id === anaId));
  await assert.rejects(owner.request('conv.addMembers', { convId: other.id, userIds: [anaId] }), /guest access has ended\. Send them a new invite/);
  await assert.rejects(owner.request('conv.create', { kind: 'direct', members: [anaId] }), /guest access has ended/);
  await assert.rejects(owner.request('conv.create', { kind: 'space', name: 'New', members: [anaId] }), /guest access has ended/);
  assert.equal(grants(o, anaId).filter((g) => g.ended_at === null).length, 0);
  assert.equal((hub.store.db.prepare('SELECT COUNT(*) AS n FROM conv_members WHERE user_id = ?').get(anaId) as { n: number }).n, 0);

  // someone made a guest by an administrator has no dated access: added to a group, they get no grant (so none without an end)
  await owner.request('admin.setRole', { userId: me(ravi), role: 'guest' });
  await owner.request('conv.addMembers', { convId: other.id, userIds: [me(ravi)] });
  assert.ok((await ravi.request('conv.list')).some((c) => c.id === other.id));
  assert.deepEqual(grants(o, me(ravi)), []);
  assert.equal((hub.store.db.prepare('SELECT COUNT(*) AS n FROM guest_grants WHERE until IS NULL').get() as { n: number }).n, 0);
});

test('a guest with no invite behind them is not signed out by someone ending a one-to-one', async () => {
  const o = await office();
  const { hub, owner, priya, ravi } = o;
  const meera = await staff(o, 'meera');
  await priya.request('conv.create', { kind: 'space', name: 'Priya runs this', private: true });
  const kept = await owner.request('conv.create', { kind: 'space', name: 'Ravi is in this', private: true, members: [me(ravi)] });
  await owner.request('admin.setRole', { userId: me(ravi), role: 'guest' }); // made a guest by an administrator: no grants
  await assert.rejects(meera.request('conv.create', { kind: 'direct', members: [me(ravi)] }), /Guests are invited by/, 'a plain member cannot open the Direct to begin with');
  const dm = await priya.request('conv.create', { kind: 'direct', members: [me(ravi)] });
  assert.deepEqual(grants(o, me(ravi)), []);
  await assert.rejects(priya.request('guests.end', { userId: me(ravi), direct: true }), /not found/);
  await assert.rejects(priya.request('guests.end', { userId: me(ravi) }), /not found/);
  // and if such a guest did hold one dated access to a Direct, ending it takes them out of that Direct only
  hub.store.db.prepare('INSERT INTO guest_grants (id, user_id, conv_id, kind, invite_id, invited_by, until, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)').run('G1', me(ravi), dm.id, 'direct', me(priya), Date.now() + DAY, Date.now());
  await assert.rejects(meera.request('guests.end', { userId: me(ravi), direct: true }), /not found/, 'only who invited them, the group\'s owner or admins, or an administrator');
  await priya.request('guests.end', { userId: me(ravi), direct: true });
  assert.equal(ravi.state.kind, 'ready', 'still signed in');
  const left = (await ravi.request('conv.list')).map((c) => c.id);
  assert.ok(left.includes(kept.id) && !left.includes(dm.id));
});

test('guests from before grants: moved over once, whole, and a second run changes nothing', async () => {
  const o = await office();
  const { hub, owner, priya, ravi } = o;
  const db = hub.store.db;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', private: true, members: [me(ravi)] });
  const running = person(o, 'ana', (await priya.request('guests.inviteToSpace', { convId: sp.id, name: 'Ana', days: 30 })).code);
  const idB = createIdentity();
  const ended = person(o, 'bob', (await priya.request('guests.inviteToSpace', { convId: sp.id, name: 'Bob', days: 30 })).code, idB);
  await until(running, (s) => s.kind === 'ready');
  await until(ended, (s) => s.kind === 'ready');
  const [anaId, bobId] = [me(running), me(ended)];
  const anaUntil = Date.now() + 12 * DAY;
  // the database as an older hub left it: no grants; Ana's access running, Bob's ended (no date, no device) but still listed
  ended.disconnect();
  db.exec("DELETE FROM guest_grants; DELETE FROM meta WHERE key = 'guest_grants_migrated'");
  db.prepare('UPDATE guest_access SET until = ?, ended_at = NULL WHERE user_id = ?').run(anaUntil, anaId);
  db.prepare('UPDATE guest_access SET until = NULL, ended_at = NULL WHERE user_id = ?').run(bobId);
  hub.store.setDeviceStatus(idB.deviceId, 'revoked', null);
  const membersBefore = (await priya.request('conv.list')).find((c) => c.id === sp.id)!.members;
  assert.ok(membersBefore.includes(bobId));

  hub.guests.migrateGrants();

  const a = grants(o, anaId);
  assert.deepEqual(a.map((g) => [g.conv_id, g.kind, g.invited_by, g.until, g.ended_at]), [[sp.id, 'space', me(priya), anaUntil, null]]);
  assert.deepEqual(grants(o, bobId), []);
  const now = (await priya.request('conv.list')).find((c) => c.id === sp.id)!.members;
  assert.deepEqual([...now].sort(), [me(priya), me(ravi), anaId].sort(), 'the ended guest is out; people from the office and the running guest are not touched');
  const told = (await system(priya, sp.id)).at(-1)!;
  assert.deepEqual([told.kind, told.why, told.users], ['removed', 'guestEnded', [bobId]]);
  assert.ok(db.prepare("SELECT 1 FROM meta WHERE key = 'guest_grants_migrated'").get());
  assert.equal(running.state.kind, 'ready');
  // Bob comes back only by a new invite
  await owner.request('conv.addMembers', { convId: (await owner.request('conv.create', { kind: 'space', name: 'Other', private: true })).id, userIds: [bobId] });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM conv_members WHERE user_id = ?').get(bobId) as { n: number }).n, 0);

  // again: nothing changes, even with the flag cleared (a guest who has grants is done)
  const count = () => [(db.prepare('SELECT COUNT(*) AS n FROM guest_grants').get() as { n: number }).n, (db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conv_id = ?').get(sp.id) as { n: number }).n];
  const before = count();
  hub.guests.migrateGrants();
  db.exec("DELETE FROM meta WHERE key = 'guest_grants_migrated'");
  hub.guests.migrateGrants();
  assert.deepEqual(count(), before);
});

test('one guest whose expiry goes wrong does not hold up the others', async () => {
  const o = await office();
  const { hub, priya } = o;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', private: true });
  const one = person(o, 'ana', (await priya.request('guests.inviteToSpace', { convId: sp.id, name: 'Ana', days: 7 })).code);
  const two = person(o, 'bob', (await priya.request('guests.inviteToSpace', { convId: sp.id, name: 'Bob', days: 7 })).code);
  await until(one, (s) => s.kind === 'ready');
  await until(two, (s) => s.kind === 'ready');
  const [first, second] = [me(one), me(two)].sort(); // the timer takes them in this order
  // it goes wrong late: after the grant is marked and the guest is out of the Space, as their device is signed out
  const set = hub.store.setDeviceStatus.bind(hub.store);
  hub.store.setDeviceStatus = (id, status, actor) => { if (hub.store.device(id)?.userId === first) throw new Error('disk full'); return set(id, status, actor); };
  const problems: string[] = [];
  hub.guests.problem = (what) => { problems.push(what); };
  assert.doesNotThrow(() => hub.guests.tick(Date.now() + 8 * DAY));
  hub.store.setDeviceStatus = set;
  assert.equal(problems.length, 1);
  const members = async () => (await priya.request('conv.list')).find((c) => c.id === sp.id)!.members;
  assert.ok(!(await members()).includes(second), 'the guest after the one that failed was still taken out');
  // the one that failed is as they were, all of it: nothing half-ended that the timer would never look at again
  assert.equal(grants(o, first)[0].ended_at, null);
  assert.ok((await members()).includes(first));
  assert.ok(hub.store.devices().some((d) => d.userId === first && d.status === 'approved'));
  assert.ok(!(await system(priya, sp.id)).some((s) => s.kind === 'removed' && s.users?.includes(first)), 'and the Space was not told they had gone');
  // so the next turn of the timer ends it
  hub.guests.tick(Date.now() + 8 * DAY);
  assert.ok(grants(o, first)[0].ended_at !== null);
  assert.ok(!(await members()).includes(first));
  assert.ok(!hub.store.devices().some((d) => d.userId === first && d.status === 'approved'));
  assert.equal((await system(priya, sp.id)).at(-1)!.why, 'guestExpired');
});

test('an ended guest comes back only on an invite made after their access ended; a device an administrator removed does not come back', async () => {
  const o = await office();
  const { owner, priya } = o;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', private: true, members: [me(owner)] });
  const many = await owner.request('admin.guests.invite', { spaceIds: [sp.id], accessDays: 30, validDays: 7, uses: 5 });
  const first = createIdentity();
  const ana = person(o, 'ana', many.code, first);
  await until(ana, (s) => s.kind === 'ready');
  const anaId = me(ana);
  await owner.request('admin.guests.end', { userId: anaId });
  await until(ana, (s) => s.kind === 'rejected');

  // the code still has uses and days left: not for her, on a new device or the old one
  for (const again of [person(o, 'ana', many.code), person(o, 'ana', many.code, first)]) {
    await until(again, (s) => s.kind === 'rejected');
    assert.match(reason(again), /made before your guest access ended/);
  }
  assert.ok(!(await priya.request('conv.list')).find((c) => c.id === sp.id)!.members.includes(anaId));
  // someone else may still use it
  const bob = person(o, 'bob', many.code);
  await until(bob, (s) => s.kind === 'ready');
  // and an invite made now lets her back
  const back = person(o, 'ana', (await priya.request('guests.inviteToSpace', { convId: sp.id, name: 'Ana', days: 7 })).code, first);
  await until(back, (s) => s.kind === 'ready');
  assert.equal(me(back), anaId);

  // ended from one group only, she does not get it back from the old code on another device either
  const b = await priya.request('conv.create', { kind: 'space', name: 'Second', private: true });
  await priya.request('conv.addMembers', { convId: b.id, userIds: [anaId] });
  await priya.request('guests.end', { userId: anaId, convId: sp.id });
  assert.equal(back.state.kind, 'ready');
  // (a device the hub has not seen is never taken for her: it is a guest of its own, and gets nothing she was ended from)
  const phone = person(o, 'ana', many.code);
  await until(phone, (s) => s.kind === 'ready');
  assert.notEqual(me(phone), anaId);
  assert.deepEqual(await names(phone), []);

  // a device an administrator removed is not let back by an invite
  await owner.request('admin.revoke', { deviceId: first.deviceId });
  await until(back, (s) => s.kind === 'rejected');
  const removed = person(o, 'ana', (await priya.request('guests.inviteToSpace', { convId: b.id, name: 'Ana', days: 7 })).code, first);
  await until(removed, (s) => s.kind === 'rejected');
  assert.match(reason(removed), /removed by an administrator/);
  // nor does a fresh device under her name get in on a code that is still open, while she has access
  assert.equal(o.hub.guests.mayReturn(first.deviceId), false);
  const fresh = person(o, 'ana', many.code);
  await until(fresh, (s) => s.kind === 'rejected');
  assert.match(reason(fresh), /administrator removed a device of this account/);
});

test('an invite never puts a new device on the account of another guest: the name a computer gives proves nothing', async () => {
  const o = await office();
  const { owner, priya } = o;
  const hers = await priya.request('conv.create', { kind: 'space', name: 'Ana only', private: true });
  const other = await priya.request('conv.create', { kind: 'space', name: 'Tender', private: true, members: [me(owner)] });
  const ana = person(o, 'ana', (await priya.request('guests.inviteToSpace', { convId: hers.id, name: 'Ana', email: 'ana@clientco.example', days: 30 })).code);
  await until(ana, (s) => s.kind === 'ready');
  const anaId = me(ana);
  await send(priya, hers.id, 'for Ana alone');

  // someone else, holding an invite of their own, gives the same account name as hers
  const open = await owner.request('admin.guests.invite', { spaceIds: [other.id], accessDays: 30, validDays: 7, uses: 5 });
  const mallory = person(o, 'ana', open.code);
  await until(mallory, (s) => s.kind === 'ready');
  assert.notEqual(me(mallory), anaId, 'a guest of their own');
  assert.deepEqual(await names(mallory), ['Tender']);
  await assert.rejects(mallory.request('msg.list', { convId: hers.id }));
  assert.equal(o.hub.store.devices().filter((d) => d.userId === anaId).length, 1, 'no device was added to her account');
  // Nor does a one-time invite made out to her own email address: nobody checks an address typed on an invite, so
  // someone in the office who may invite could make one, keep the code and sign in as her. They get a guest of
  // their own; and so, for the same reason, does she on a new laptop.
  const kept = person(o, 'ana', (await priya.request('guests.inviteToSpace', { convId: other.id, name: 'Ana', email: 'Ana@ClientCo.example', days: 7 })).code);
  await until(kept, (s) => s.kind === 'ready');
  assert.notEqual(me(kept), anaId);
  assert.deepEqual(await names(kept), ['Tender']);
  await assert.rejects(kept.request('msg.list', { convId: hers.id }));
  assert.equal(o.hub.store.devices().filter((d) => d.userId === anaId).length, 1);
  assert.deepEqual(await names(ana), ['Ana only'], 'and she was given nothing she was not invited to');

  // a guest invite never puts a device on a staff account either: under a colleague's name it is an ordinary new
  // device, waiting for an administrator, and the invite is not used
  const one = await owner.request('admin.guests.invite', { spaceIds: [other.id], accessDays: 30, validDays: 7, uses: 1 });
  const asPriya = createIdentity();
  const fake = new HubClient({ identity: asPriya, account: { username: 'priya', domain: 'DEX', displayName: 'Priya', hostname: 'somewhere' } });
  cleanups.push(() => fake.disconnect());
  fake.setInvite(one.code);
  fake.connect({ host: '127.0.0.1', port: o.hub.port, fp: o.hub.fingerprint });
  await until(fake, (s) => s.kind === 'pending');
  const dev = o.hub.store.device(asPriya.deviceId)!;
  assert.deepEqual([dev.userId, dev.status], [me(priya), 'pending']);
  assert.equal((o.hub.store.db.prepare('SELECT uses FROM guest_invites WHERE id = ?').get(one.id) as { uses: number }).uses, 0);

  // a second device of her own that she removed herself is not "an administrator removed a device": the open code still works for a newcomer under her name
  const second = createIdentity();
  const spare = new HubClient({ identity: second, account: { username: 'ana', domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ana-SPARE' } });
  cleanups.push(() => spare.disconnect());
  spare.connect({ host: '127.0.0.1', port: o.hub.port, fp: o.hub.fingerprint });
  await until(spare, (s) => s.kind === 'pending');
  assert.equal(o.hub.store.device(second.deviceId)!.userId, anaId);
  await owner.request('admin.decide', { deviceId: second.deviceId, approve: true });
  await until(spare, (s) => s.kind === 'ready');
  await ana.request('me.devices.remove', { deviceId: second.deviceId });
  const newcomer = person(o, 'ana', open.code);
  await until(newcomer, (s) => s.kind === 'ready');
  assert.notEqual(me(newcomer), anaId);
});

test('meetings are no side door: a guest joins a meeting thread or a meeting Space only as Add people would let them, and with an end', async () => {
  const o = await office();
  const { hub, owner, priya, ravi } = o;
  const site = await priya.request('conv.create', { kind: 'space', name: 'Site', private: true, members: [me(owner)] });
  const ana = person(o, 'ana', (await priya.request('guests.inviteToSpace', { convId: site.id, name: 'Ana', days: 30 })).code);
  const bea = person(o, 'bea', (await priya.request('guests.inviteToSpace', { convId: site.id, name: 'Bea', days: 30 })).code);
  await until(ana, (s) => s.kind === 'ready');
  await until(bea, (s) => s.kind === 'ready');
  const [anaId, beaId] = [me(ana), me(bea)];
  await owner.request('admin.guests.end', { userId: beaId });
  const inConv = async (who: HubClient, convId: string, userId: string) => (await who.request('conv.list')).find((c) => c.id === convId)!.members.includes(userId);
  const join = (c: HubClient, id: string) => c.request('meet.join', { id }) as Promise<{ room?: { id: string }; waiting?: string }>;

  // the office has guest invites outside the Control room turned off
  await owner.request('admin.policy.set', { spaceGuestInvites: false });
  const start = Date.now() + 3600_000;
  const ev = await ravi.request('cal.create', { title: 'Tie-in review', startAt: start, endAt: start + 3600_000, attendees: [me(priya)], online: true }) as { id: string; convId: string };
  assert.ok(ev.convId, 'the meeting has its thread');
  // (i) the organiser puts a guest on the invitation: the thread does not take her
  await ravi.request('cal.update', { eventId: ev.id, attendees: [me(priya), anaId] });
  assert.equal(await inConv(ravi, ev.convId, anaId), false);
  // (ii) nor by naming her the owner of an action point
  const said = await send(ravi, ev.convId, 'Send the tie-in list');
  await assert.rejects(ravi.request('ap.create', { messageId: said.id, ownerId: anaId }), /is a guest and is not in this conversation/);
  assert.equal(await inConv(ravi, ev.convId, anaId), false);
  // (iii) let into a meeting from its lobby, she is in the call and not in the Space behind it
  const m = await priya.request('meet.create', { title: 'Quick call', settings: { lobby: 'everyone' } }) as { id: string; convId: string };
  const room = (await join(priya, m.id)).room!;
  assert.equal((await join(ana, m.id)).waiting, 'admit');
  await priya.request('room.admit', { roomId: room.id, all: true, allow: true });
  assert.ok((await join(ana, m.id)).room, 'in the call');
  const space = (await priya.request('meet.get', { id: m.id }) as { convId: string }).convId;
  assert.equal(await inConv(priya, space, anaId), false);
  assert.deepEqual(grants(o, anaId).map((g) => g.conv_id), [site.id]);

  // with the switch on, the thread's organiser may bring a guest into it, as its owner may with Add people
  await owner.request('admin.policy.set', { spaceGuestInvites: true });
  await ravi.request('cal.update', { eventId: ev.id, attendees: [me(priya), anaId, beaId] });
  assert.equal(await inConv(ravi, ev.convId, anaId), true);
  const g = grants(o, anaId).find((x) => x.conv_id === ev.convId)!;
  assert.ok(g && g.until !== null && g.invited_by === me(ravi), 'with an access of its own that ends');
  // someone whose access has ended is not brought back by an invitation, an action point or a lobby
  assert.equal(await inConv(ravi, ev.convId, beaId), false);
  await assert.rejects(ravi.request('ap.create', { messageId: said.id, ownerId: beaId }), /is a guest and is not in this conversation|was not found/);
  assert.equal(hub.messaging.ensureMember(ev.convId, beaId, o.hub.store.userById(me(owner))), false, 'not by an administrator either');
  assert.equal(hub.messaging.ensureMember(site.id, anaId), true, 'already in it');
  assert.equal(hub.messaging.ensureMember(space, anaId), false, 'nobody bringing her: no');
  // a host who may invite there lets her in from the lobby: now the Space too, with an end
  const m2 = await priya.request('meet.create', { title: 'Second call', settings: { lobby: 'everyone' } }) as { id: string };
  const room2 = (await join(priya, m2.id)).room!;
  await join(ana, m2.id);
  await priya.request('room.admit', { roomId: room2.id, all: true, allow: true });
  const space2 = (await priya.request('meet.get', { id: m2.id }) as { convId: string }).convId;
  assert.equal(await inConv(priya, space2, anaId), true);
  assert.ok(grants(o, anaId).find((x) => x.conv_id === space2)!.until !== null);
});

test('a date in the Control room is a date everywhere: a guest in no conversation who is put in one gets that end, and is signed out when it passes', async () => {
  const o = await office();
  const { hub, owner, priya } = o;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', private: true, members: [me(owner)] });
  const gone = await owner.request('conv.create', { kind: 'space', name: 'Closed job', private: true });
  const code = (await owner.request('admin.guests.invite', { spaceIds: [gone.id], accessDays: 5, validDays: 7, uses: 2 })).code;
  // the invite's only Space is taken away before it is used: the guests it lets in are in nothing
  hub.store.db.prepare("UPDATE guest_invites SET space_ids = '[]'").run();
  const ana = person(o, 'ana', code);
  const bob = person(o, 'bob', code);
  await until(ana, (s) => s.kind === 'ready');
  await until(bob, (s) => s.kind === 'ready');
  const [anaId, bobId] = [me(ana), me(bob)];
  assert.deepEqual(grants(o, anaId), []);
  assert.ok(Math.abs(hub.guests.until(anaId)! - (Date.now() + 5 * DAY)) < 60_000, 'the invite gave them a date all the same');

  // an administrator extends her, then puts her in a Space: the membership ends on the date shown
  const shown = (await owner.request('admin.guests.extend', { userId: anaId, days: 10 })).until;
  assert.ok(Math.abs(shown - (Date.now() + 15 * DAY)) < 60_000);
  await owner.request('conv.addMembers', { convId: sp.id, userIds: [anaId] });
  assert.deepEqual(grants(o, anaId).map((g) => [g.conv_id, g.until, g.ended_at]), [[sp.id, shown, null]]);
  assert.equal(hub.guests.until(anaId), shown);

  // Bob is never put anywhere: his date passes and he is signed out; hers has not
  hub.guests.tick(Date.now() + 6 * DAY);
  await until(bob, (s) => s.kind === 'rejected');
  assert.ok(!hub.store.devices().some((d) => d.userId === bobId && d.status === 'approved'));
  assert.equal(ana.state.kind, 'ready');
  hub.guests.tick(Date.now() + 16 * DAY);
  await until(ana, (s) => s.kind === 'rejected');
  assert.ok(!(await priya.request('conv.list')).find((c) => c.id === sp.id)!.members.includes(anaId));
});

test('"May invite guests" ends when the person is made a guest, and does not come back when they are made a member again', async () => {
  const o = await office();
  const { hub, owner, priya } = o;
  const flag = () => (hub.store.db.prepare('SELECT guest_inviter FROM users WHERE id = ?').get(me(priya)) as { guest_inviter: number | null }).guest_inviter;
  const seen = async () => (await owner.request('directory.list')).users.find((u) => u.id === me(priya))!.guestInviter === true;
  await owner.request('admin.setGuestInviter', { userId: me(priya), on: true });
  assert.equal(await seen(), true);
  await owner.request('admin.setRole', { userId: me(priya), role: 'guest' });
  assert.equal(flag(), null, 'the mark is taken off, not only hidden');
  await owner.request('admin.setRole', { userId: me(priya), role: 'member' });
  assert.equal(await seen(), false, 'a member again: an administrator ticks it again if she is to invite');
  assert.equal(flag(), null);
});

test('access ends on its date, not at the timer’s next turn: a guest whose time in a conversation is up cannot send or read there, and is taken out at once', async () => {
  const o = await office();
  const { hub, priya } = o;
  const a = await priya.request('conv.create', { kind: 'space', name: 'Space A', private: true });
  const b = await priya.request('conv.create', { kind: 'space', name: 'Space B', private: true });
  const ana = guest(o, (await priya.request('guests.inviteToSpace', { convId: a.id, name: 'Ana Client', days: 7 })).code);
  await until(ana, (s) => s.kind === 'ready');
  const anaId = me(ana);
  await priya.request('conv.addMembers', { convId: b.id, userIds: [anaId] });
  await send(priya, a.id, 'For Ana, while her access runs');
  await send(ana, a.id, 'Thanks');
  // her time in Space A is up; the hub's timer has not come round yet
  hub.store.db.prepare('UPDATE guest_grants SET until = ? WHERE user_id = ? AND conv_id = ?').run(Date.now() - 1000, anaId, a.id);
  await assert.rejects(send(ana, a.id, 'One more thing'), /Conversation not found/);
  await assert.rejects(ana.request('msg.list', { convId: a.id }), /Conversation not found/);
  assert.deepEqual(await names(ana), ['Space B'], 'nor is it in her list');
  await send(ana, b.id, 'Still here');
  assert.ok(((await priya.request('msg.list', { convId: a.id })).messages as Message[]).length >= 2, 'the people of the office read on as before');
  // and the refusal brought the ending forward: she is out of Space A now
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM conv_members WHERE conv_id = ? AND user_id = ?').get(a.id, anaId)!.n, 0);
  assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM guest_grants WHERE user_id = ? AND conv_id = ? AND ended_at IS NULL').get(anaId, a.id)!.n, 0);
  assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM guest_grants WHERE user_id = ? AND conv_id = ? AND ended_at IS NULL').get(anaId, b.id)!.n, 1, 'her other access is untouched');
});

test('an ending whose last step fails is made good at the timer’s next turn: an ended guest’s notifications do not stay on', async () => {
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(201).end(); }); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/push/ana`;
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const keys = { p256dh: Buffer.from(await crypto.subtle.exportKey('raw', ua.publicKey)).toString('base64url'), auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url') };
  const prefs = { notifyFor: 'all', showPreviews: true, quietFrom: null, quietTo: null, zone: 'Asia/Kolkata', silent: false } as never;
  const o = await office({ webPush: { allowLocal: true } });
  const { hub, priya } = o;
  const subs = () => (hub.store.db.prepare('SELECT COUNT(*) AS n FROM push_subs WHERE user_id = ?').get(anaId) as { n: number }).n;
  const owed = () => (hub.store.db.prepare('SELECT COUNT(*) AS n FROM guest_cutoffs').get() as { n: number }).n;
  const a = await priya.request('conv.create', { kind: 'space', name: 'Space A', private: true });
  const ana = guest(o, (await priya.request('guests.inviteToSpace', { convId: a.id, name: 'Ana Client', days: 7 })).code);
  await until(ana, (s) => s.kind === 'ready');
  const anaId = me(ana);
  await ana.request('push.subscribe', { endpoint, keys, prefs });
  assert.equal(subs(), 1);
  // the step after the ending is written goes wrong once (a locked file, say)
  const push = (hub as unknown as { webPush: { unsubscribe(id: string): void } }).webPush;
  const real = push.unsubscribe.bind(push);
  let failed = 0;
  push.unsubscribe = (id: string) => { if (!failed++) throw new Error('database is locked'); real(id); };
  await priya.request('guests.end', { userId: anaId });
  assert.equal(failed, 1);
  assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM guest_grants WHERE user_id = ? AND ended_at IS NULL').get(anaId)!.n, 0, 'the ending itself stands');
  hub.guests.tick();
  assert.equal(subs(), 0, 'tried again: her subscription is gone');
  assert.equal(owed(), 0, 'and nothing is owed any more');
});
