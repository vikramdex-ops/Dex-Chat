// Group management: a Space's owner, its admins, its members and its guests; who may change what;
// and guest invites to a Space or a one-to-one, from making one to withdrawing it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createIdentity } from '@dex/core';
import type { Message } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { office, until, me, send, cleanups } from './office.ts';

after(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

type Office = Awaited<ReturnType<typeof office>>;

async function staff(o: Office, username: string): Promise<HubClient> {
  const { c, identity } = await o.join(username);
  await o.owner.request('admin.decide', { deviceId: identity.deviceId, approve: true });
  await until(c, (s) => s.kind === 'ready');
  return c;
}

function guest(o: Office, code: string, username = 'ana'): HubClient {
  const g = new HubClient({ identity: createIdentity(), account: { username, domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ANA-LAPTOP' } });
  cleanups.push(() => g.disconnect());
  g.setInvite(code);
  g.connect({ host: '127.0.0.1', port: o.hub.port, fp: o.hub.fingerprint });
  return g;
}

const notices = async (c: HubClient, convId: string) =>
  ((await c.request('msg.list', { convId })).messages as Message[]).filter((m) => m.system).map((m) => `${m.system!.kind}:${m.system!.users.join(',')}`);

test('a Space: the owner and admins change it; members cannot; open or closed and archiving are the owner’s', async () => {
  const o = await office();
  const { priya, ravi } = o;
  const meera = await staff(o, 'meera');
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', members: [me(ravi), me(meera)] });
  assert.equal(sp.addPolicy, 'everyone');

  // a member changes nothing
  await assert.rejects(ravi.request('conv.update', { convId: sp.id, name: 'Mine now' }), /moderator|administrator/);
  await assert.rejects(ravi.request('conv.settings', { convId: sp.id, moderators: [me(ravi)] }), /moderator|administrator/);
  await assert.rejects(ravi.request('conv.removeMember', { convId: sp.id, userId: me(meera) }), /moderators/);
  await assert.rejects(ravi.request('conv.archive', { convId: sp.id, archived: true }), /owner/);
  await assert.rejects(ravi.request('conv.transfer', { convId: sp.id, userId: me(ravi) }), /owner/);

  // the owner makes Ravi an admin: he may rename, describe and remove, but not close, archive, hand over or remove the owner
  const withAdmin = await priya.request('conv.settings', { convId: sp.id, moderators: [me(ravi)] });
  assert.deepEqual(withAdmin.moderators, [me(ravi)]);
  const renamed = await ravi.request('conv.update', { convId: sp.id, name: 'P-12 Pipe rack', topic: 'Rack between units 3 and 4' });
  assert.equal(renamed.name, 'P-12 Pipe rack');
  assert.equal(renamed.topic, 'Rack between units 3 and 4');
  await assert.rejects(ravi.request('conv.update', { convId: sp.id, private: true }), /owner/);
  await assert.rejects(ravi.request('conv.archive', { convId: sp.id, archived: true }), /owner/);
  await assert.rejects(ravi.request('conv.transfer', { convId: sp.id, userId: me(ravi) }), /owner/);
  await assert.rejects(ravi.request('conv.removeMember', { convId: sp.id, userId: me(priya) }), /owner of a Space cannot be removed/);
  // a name another Space has is refused
  await priya.request('conv.create', { kind: 'space', name: 'Taken' });
  await assert.rejects(ravi.request('conv.update', { convId: sp.id, name: 'taken' }), /already exists/);

  // closed, then open again: the owner
  assert.equal((await priya.request('conv.update', { convId: sp.id, private: true })).private, true);
  assert.equal((await priya.request('conv.update', { convId: sp.id, private: false })).private, false);

  // who adds people: admins only, when the owner or an admin says so
  await meera.request('conv.settings', { convId: sp.id, addPolicy: 'moderators' }).then(() => assert.fail('a member set it'), () => {});
  assert.equal((await ravi.request('conv.settings', { convId: sp.id, addPolicy: 'moderators' })).addPolicy, 'moderators');
  const arun = await staff(o, 'arun');
  await assert.rejects(meera.request('conv.addMembers', { convId: sp.id, userIds: [me(arun)] }), /owner and admins/);
  assert.ok((await ravi.request('conv.addMembers', { convId: sp.id, userIds: [me(arun)] })).members.includes(me(arun)));
  // an admin removes a member; the removed person no longer has the Space
  await ravi.request('conv.removeMember', { convId: sp.id, userId: me(arun) });
  assert.ok(!(await arun.request('conv.list')).some((c) => c.id === sp.id));

  // only people in the Space, from the office, can be admins
  await assert.rejects(priya.request('conv.settings', { convId: sp.id, moderators: [me(arun)] }), /Only people in this Space/);

  // who posts: admins only (announcements); a member is refused, an admin is not
  await priya.request('conv.settings', { convId: sp.id, postPolicy: 'moderators' });
  await assert.rejects(send(meera, sp.id, 'hello'), /Only moderators post/);
  await send(ravi, sp.id, 'Notice from an admin');
  await priya.request('conv.settings', { convId: sp.id, postPolicy: 'everyone' });

  // demoted: Ravi is a member again and changes nothing
  await priya.request('conv.settings', { convId: sp.id, moderators: [] });
  await assert.rejects(ravi.request('conv.update', { convId: sp.id, name: 'Again' }), /moderator|administrator/);

  // the owner hands the Space to Meera and stays on as an admin; Meera now archives and restores it
  const handed = await priya.request('conv.transfer', { convId: sp.id, userId: me(meera) });
  assert.equal(handed.createdBy, me(meera));
  assert.deepEqual(handed.moderators, [me(priya)]);
  await assert.rejects(priya.request('conv.archive', { convId: sp.id, archived: true }), /owner/);
  assert.equal((await meera.request('conv.archive', { convId: sp.id, archived: true })).archived, true);
  await assert.rejects(send(ravi, sp.id, 'after'), /archived/);
  await assert.rejects(priya.request('conv.addMembers', { convId: sp.id, userIds: [me(arun)] }), /archived/);
  assert.equal((await meera.request('conv.archive', { convId: sp.id, archived: false })).archived, false);

  // the conversation says what happened, in order
  const said = await notices(priya, sp.id);
  for (const want of [`promoted:${me(ravi)}`, 'renamed:', 'described:', 'closed:', 'opened:', `added:${me(arun)}`, `removed:${me(arun)}`, `demoted:${me(ravi)}`, `owner:${me(meera)}`, 'archived:', 'restored:']) {
    assert.ok(said.includes(want), `notice ${want} in ${said.join(' ')}`);
  }
  assert.ok(said.indexOf('archived:') < said.indexOf('restored:'));

  // an owner who leaves hands the Space to its longest-standing admin
  await meera.request('conv.leave', { convId: sp.id });
  const after = (await priya.request('conv.list')).find((c) => c.id === sp.id)!;
  assert.equal(after.createdBy, me(priya));
  assert.ok(!after.members.includes(me(meera)));
  // an administrator of the office can always step in, for a Space they are in
  await priya.request('conv.addMembers', { convId: sp.id, userIds: [me(o.owner)] });
  assert.equal((await o.owner.request('conv.transfer', { convId: sp.id, userId: me(ravi) })).createdBy, me(ravi));
});

test('a guest invite: checked by the hub, for one use, to its Space only; withdrawn or ended by those who may', async () => {
  const o = await office();
  const { owner, priya, ravi } = o;
  await owner.request('admin.policy.set', { spaceGuestInvites: true });
  const sp = await priya.request('conv.create', { kind: 'space', name: 'P-12 client', private: true, members: [me(ravi)] });
  const other = await priya.request('conv.create', { kind: 'space', name: 'P-12 internal', members: [me(ravi)] });
  const ask = { convId: sp.id, name: 'Ana Client', company: 'ClientCo', days: 30, email: 'ana@clientco.example', kind: 'client' as const };

  // what is written is checked
  await assert.rejects(priya.request('guests.inviteToSpace', { ...ask, email: 'not an address' }), /email address/);
  await assert.rejects(priya.request('guests.inviteToSpace', { ...ask, email: 'a@b.example?cc=x@y.example' }), /email address/);
  await assert.rejects(priya.request('guests.inviteToSpace', { ...ask, kind: 'owner' as never }), /Guest or Client/);
  await assert.rejects(priya.request('guests.inviteToSpace', { ...ask, name: 42 as never }), /must be text/);
  await assert.rejects(priya.request('guests.inviteToSpace', { ...ask, days: 1000 }), /days/);
  // a member who is not an admin of the Space cannot invite, see below; nor withdraw
  await assert.rejects(ravi.request('guests.inviteToSpace', ask), /Guests are invited by/);

  const inv = await priya.request('guests.inviteToSpace', { ...ask, name: 'Ana\r\nClient' });
  assert.equal(inv.guestName, 'Ana Client', 'no line breaks in a name');
  assert.equal(inv.email, 'ana@clientco.example');
  assert.equal(inv.kind, 'client');
  assert.equal(inv.maxUses, 1);
  assert.equal(inv.outside, null, 'no way in from outside until access from outside is on');

  // the Space lists it as open; a plain member sees it but may not withdraw it
  const before = await ravi.request('guests.forConv', { convId: sp.id });
  assert.deepEqual(before.invites.map((i) => i.id), [inv.id]);
  assert.equal(before.canInvite, false);
  assert.equal((await priya.request('guests.forConv', { convId: sp.id })).canInvite, true);
  await assert.rejects(ravi.request('guests.revokeInvite', { id: inv.id }), /not found/);

  // an invite withdrawn before it is used lets nobody in
  const dead = await priya.request('guests.inviteToSpace', ask);
  await priya.request('guests.revokeInvite', { id: dead.id });
  const refused = guest(o, dead.code, 'mallory');
  await until(refused, (s) => s.kind === 'rejected');
  assert.match((refused.state as { reason?: string }).reason ?? '', /withdrawn/);
  assert.ok(!(await priya.request('guests.forConv', { convId: sp.id })).invites.some((i) => i.id === dead.id));

  // the guest joins: a guest, badged as a client of ClientCo, in that Space only
  const g = guest(o, inv.code);
  await until(g, (s) => s.kind === 'ready');
  assert.equal(g.session!.me.role, 'guest');
  assert.equal(g.session!.me.guestKind, 'client');
  assert.equal(g.session!.me.company, 'ClientCo');
  assert.deepEqual((await g.request('conv.list')).map((c) => c.name), ['P-12 client']);
  // they see the people of their Space and nobody else, and cannot browse or join anything
  const seen = (await g.request('directory.list')).users.map((u) => u.id).sort();
  assert.deepEqual(seen, [me(priya), me(ravi), me(g)].sort());
  assert.deepEqual(await g.request('conv.browse'), []);
  await assert.rejects(g.request('conv.join', { convId: other.id }), /invited/);
  await assert.rejects(g.request('conv.create', { kind: 'space', name: 'Mine' }), /Guests cannot create/);
  await assert.rejects(g.request('conv.addMembers', { convId: sp.id, userIds: [me(owner)] }), /Guests cannot add/);
  await assert.rejects(g.request('conv.create', { kind: 'direct', members: [me(owner)] }), /from their Spaces only/);
  await assert.rejects(g.request('guests.forConv', { convId: sp.id }), /Only people in the office/);
  await assert.rejects(g.request('guests.inviteDirect', { userIds: [me(priya)], name: 'Friend', days: 7 }), /Only people in the office/);
  // a guest is never an admin or the owner
  await assert.rejects(priya.request('conv.settings', { convId: sp.id, moderators: [me(g)] }), /guest cannot be an admin/);
  await assert.rejects(priya.request('conv.transfer', { convId: sp.id, userId: me(g) }), /someone from the office/);

  // both ways
  await send(g, sp.id, 'Hello from the client');
  await send(priya, sp.id, 'Welcome, Ana');
  const bodies = (await g.request('msg.list', { convId: sp.id })).messages.map((m) => m.body);
  assert.ok(bodies.includes('Hello from the client') && bodies.includes('Welcome, Ana'));
  assert.ok((await notices(priya, sp.id)).includes(`added:${me(g)}`), 'the Space is told who brought the guest in');

  // used once: the same code lets nobody else in
  const second = guest(o, inv.code, 'second');
  await until(second, (s) => s.kind === 'rejected');
  assert.match((second.state as { reason?: string }).reason ?? '', /already been used/);

  // the Space lists the guest with who invited them and until when; Ravi may not end it, Priya may
  const roster = await ravi.request('guests.forConv', { convId: sp.id });
  assert.equal(roster.guests.length, 1);
  assert.equal(roster.guests[0].userId, me(g));
  assert.equal(roster.guests[0].invitedBy, me(priya));
  assert.equal(roster.guests[0].canEnd, false);
  assert.ok((roster.guests[0].until ?? 0) > Date.now() + 29 * 86400_000);
  await assert.rejects(ravi.request('guests.end', { userId: me(g) }), /not found/);
  await assert.rejects(priya.request('guests.end', { userId: me(ravi) }), /not found/, 'only guests');
  await priya.request('guests.end', { userId: me(g) });
  await until(g, (s) => s.kind !== 'ready');
  assert.ok((await owner.request('admin.audit', { limit: 50 })).some((e) => e.action === 'guest.ended' && e.actor === me(priya)));
});

test('a one-to-one invite: the guest gets Direct conversations with the chosen people, and sees only them', async () => {
  const o = await office();
  const { owner, priya, ravi } = o;
  const ask = { userIds: [me(priya)], name: 'Carl Consultant', days: 7 };

  // plain staff do not invite guests (guest-access.test.ts has who may); Priya runs a group, so she may
  await assert.rejects(priya.request('guests.inviteDirect', ask), /Guests are invited by/);
  await priya.request('conv.create', { kind: 'space', name: 'Priya runs this', private: true });
  // on unless the office turned it off; then people who are not administrators are told to ask
  await owner.request('admin.policy.set', { spaceGuestInvites: false });
  await assert.rejects(priya.request('guests.inviteDirect', ask), /Ask an administrator/);
  await owner.request('admin.policy.set', { spaceGuestInvites: true });
  // you invite a guest to talk to you (and colleagues you add), not to someone else alone
  await assert.rejects(priya.request('guests.inviteDirect', { ...ask, userIds: [me(ravi)] }), /Include yourself/);
  await assert.rejects(priya.request('guests.inviteDirect', { ...ask, userIds: [] }), /Choose who/);
  await assert.rejects(priya.request('guests.inviteDirect', { ...ask, userIds: [me(priya), 'nobody'] }), /people in the office only/);

  const inv = await priya.request('guests.inviteDirect', { ...ask, userIds: [me(priya), me(ravi)] });
  assert.deepEqual(inv.spaceIds, []);
  assert.deepEqual(inv.directWith, [me(priya), me(ravi)]);
  assert.equal(inv.kind, 'guest');
  // its maker sees it as open; someone else's list does not have it, and they cannot withdraw it
  assert.deepEqual((await priya.request('guests.mine')).invites.map((i) => i.id), [inv.id]);
  assert.deepEqual((await ravi.request('guests.mine')).invites, []);
  await assert.rejects(ravi.request('guests.revokeInvite', { id: inv.id }), /not found/);

  const g = guest(o, inv.code, 'carl');
  await until(g, (s) => s.kind === 'ready');
  assert.equal(g.session!.me.guestKind, 'guest');
  const convs = await g.request('conv.list');
  assert.equal(convs.length, 2);
  assert.ok(convs.every((c) => c.kind === 'direct' && c.members.length === 2));
  assert.deepEqual((await g.request('directory.list')).users.map((u) => u.id).sort(), [me(priya), me(ravi), me(g)].sort());
  const withPriya = convs.find((c) => c.members.includes(me(priya)))!;
  await send(g, withPriya.id, 'Good morning');
  await send(priya, withPriya.id, 'Good morning, Carl');
  assert.equal((await priya.request('msg.list', { convId: withPriya.id })).messages.length, 2);
  // not the owner of the office, whom nobody chose
  await assert.rejects(g.request('conv.create', { kind: 'direct', members: [me(owner)] }), /from their Spaces only/);

  // the maker's list now shows the guest; an administrator may end it as well
  const mine = await priya.request('guests.mine');
  assert.deepEqual(mine.invites, [], 'used: no longer open');
  assert.equal(mine.guests[0].userId, me(g));
  assert.equal(mine.guests[0].canEnd, true);
  await owner.request('guests.end', { userId: me(g) });
  await until(g, (s) => s.kind !== 'ready');
});
