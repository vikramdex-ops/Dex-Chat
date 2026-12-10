import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIdentity } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { office, until, me } from './office.ts';

test('a Space invites a guest: only when the office allows it, only its creator, moderators or an administrator, only to that Space', async () => {
  const { hub, owner, priya, ravi } = await office();
  // Priya made the Space, Ravi is a member; another Space the guest must not see
  const p12 = await priya.request('conv.create', { kind: 'space', name: 'P-12 client', members: [me(ravi)] });
  await priya.request('conv.create', { kind: 'space', name: 'P-12 internal', members: [me(ravi)] });
  const ask = { convId: p12.id, name: 'Ana Client', company: 'ClientCo', days: 30 };

  // the policy is on unless the office turned it off; off, the Space's creator is told to ask an administrator
  assert.equal((await owner.request('policy.get')).spaceGuestInvites, true);
  await owner.request('admin.policy.set', { spaceGuestInvites: false });
  assert.equal((await owner.request('policy.get')).spaceGuestInvites, false);
  await assert.rejects(priya.request('guests.inviteToSpace', ask), /Ask an administrator/);

  await owner.request('admin.policy.set', { spaceGuestInvites: true });
  // a member who does not moderate it never can
  await assert.rejects(ravi.request('guests.inviteToSpace', ask), /created this Space, its moderators/);
  // 7, 30 or 90 days only; a name is needed
  await assert.rejects(priya.request('guests.inviteToSpace', { ...ask, days: 365 }), /7, 30, 90 days/);
  await assert.rejects(priya.request('guests.inviteToSpace', { ...ask, name: '  ' }), /name/);
  // not the Office space
  const officeSpace = (await priya.request('conv.list')).find((c) => c.everyone)!;
  await assert.rejects(priya.request('guests.inviteToSpace', { ...ask, convId: officeSpace.id }), /other than Office/);

  const inv = await priya.request('guests.inviteToSpace', { ...ask, note: 'Piping lead at ClientCo' });
  assert.match(inv.code, /^DEX-[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  assert.deepEqual(inv.spaceIds, [p12.id]);
  assert.equal(inv.maxUses, 1);
  assert.equal(inv.accessDays, 30);
  assert.equal(inv.createdInSpace, p12.id);
  assert.equal(inv.guestName, 'Ana Client');
  assert.equal(inv.company, 'ClientCo');
  // the Control room lists it, with its maker and Space
  const listed = (await owner.request('admin.guests.invites')).find((i) => i.id === inv.id)!;
  assert.equal(listed.createdBy, me(priya));
  assert.equal(listed.createdInSpace, p12.id);
  assert.ok((await owner.request('admin.audit', { limit: 50 })).some((e) => e.action === 'guest.invite' && e.actor === me(priya)));

  // the guest gets this Space only
  const g = new HubClient({ identity: createIdentity(), account: { username: 'ana', domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ANA-LAPTOP' } });
  g.setInvite(inv.code);
  g.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
  await until(g, (s) => s.kind === 'ready');
  assert.equal(g.session!.me.role, 'guest');
  assert.deepEqual((await g.request('conv.list')).map((c) => c.name), ['P-12 client']);
  g.disconnect();

  // turning the policy off later: the invite stands, new ones need an administrator
  await owner.request('admin.policy.set', { spaceGuestInvites: false });
  await assert.rejects(priya.request('guests.inviteToSpace', ask), /Ask an administrator/);
  // an archived Space takes no invites
  await owner.request('admin.policy.set', { spaceGuestInvites: true });
  await priya.request('conv.archive', { convId: p12.id, archived: true });
  await assert.rejects(priya.request('guests.inviteToSpace', ask), /archived/);
});
