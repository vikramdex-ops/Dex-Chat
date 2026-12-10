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
  const ana = guest(o, (await priya.request('guests.inviteToSpace', { convId: a.id, name: 'Ana Client', days: 90 })).code, first);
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

  // the same person, a new invite, to Space B: on a new device
  const again = guest(o, (await ravi.request('guests.inviteToSpace', { convId: b.id, name: 'Ana Client', days: 7 })).code);
  await until(again, (s) => s.kind === 'ready');
  assert.equal(me(again), anaId, 'the same guest account');
  assert.deepEqual(await names(again), ['Space B'], 'only what this invite names: nothing from before');
  assert.deepEqual(again.session!.users.map((u) => u.displayName).sort(), ['Ana Client', 'Ravi']);
  await assert.rejects(again.request('msg.list', { convId: a.id }), /not found/);
  await assert.rejects(again.request('msg.list', { convId: dm.id }), /not found/);

  // and the device she had before: signed out when her access ended, it comes back only with an invite, to that invite's Space
  await ravi.request('guests.end', { userId: anaId, convId: b.id });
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
  const ana = guest(o, (await priya.request('guests.inviteToSpace', { convId: a.id, name: 'Ana Client', days: 90 })).code);
  await until(ana, (s) => s.kind === 'ready');
  const anaId = me(ana);
  const before = (await priya.request('guests.forConv', { convId: a.id })).guests[0];
  assert.equal(before.invitedBy, me(priya));
  assert.ok(Math.abs(before.until! - (Date.now() + 90 * DAY)) < 60_000);

  // Ravi (who runs a group of his own) invites her to a one-to-one for 7 days; she takes it up on a second device
  await ravi.request('conv.create', { kind: 'space', name: 'Ravi runs this', private: true });
  const phone = guest(o, (await ravi.request('guests.inviteDirect', { userIds: [me(ravi)], name: 'Ana Client', days: 7 })).code);
  await until(phone, (s) => s.kind === 'ready');
  assert.equal(me(phone), anaId);
  assert.deepEqual(await names(phone), ['Space A', 'direct']);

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
  assert.equal(phone.state.kind, 'ready');
  assert.deepEqual((await ravi.request('guests.mine')).guests, []);
  const dm = (await ravi.request('conv.list')).find((c) => c.kind === 'direct')!;
  assert.deepEqual(dm.members, [me(ravi)]);
  const told = (await system(ravi, dm.id)).at(-1)!;
  assert.deepEqual([told.kind, told.why, told.users], ['removed', 'guestExpired', [anaId]]);
  assert.equal((await priya.request('guests.forConv', { convId: a.id })).guests[0].until, before.until);

  // ninety-one days on: the last of it runs out, and she is out and signed out
  hub.guests.tick(Date.now() + 91 * DAY);
  await until(ana, (s) => s.kind === 'rejected');
  await until(phone, (s) => s.kind === 'rejected');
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
