// A deleted Space takes nothing in: its unused guest invites are ended and refused, and automations
// neither run in it nor post into it. Nothing is erased; restoring brings the rules back as they were.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIdentity } from '@dex/core';
import type { Message } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { office, until, me, send, nextEvent, cleanups } from './office.ts';

test('an invite to a deleted Space is refused and ended; restoring the Space does not reopen it', async () => {
  const o = await office();
  const { hub, owner, priya, ravi } = o;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', private: true, members: [me(ravi)] });
  const other = await owner.request('conv.create', { kind: 'space', name: 'Flare', members: [me(priya)] });
  const inv = await priya.request('guests.inviteToSpace', { convId: sp.id, name: 'Ana Client', days: 30 });
  const two = await owner.request('admin.guests.invite', { spaceIds: [other.id], accessDays: 7, validDays: 7, uses: 1 }) as { code: string };
  assert.ok('invite' in hub.guests.check(inv.code));

  await priya.request('conv.delete', { convId: sp.id });
  const row = hub.store.db.prepare('SELECT revoked FROM guest_invites WHERE id = ?').get(inv.id) as { revoked: number };
  assert.equal(row.revoked, 1, 'ended, and still on record');
  assert.ok('invite' in hub.guests.check(two.code), 'an invite to another Space is untouched');

  // the link no longer lets anyone in
  const ana = new HubClient({ identity: createIdentity(), account: { username: 'ana', domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ANA-LAPTOP' } });
  cleanups.push(() => ana.disconnect());
  ana.setInvite(inv.code);
  ana.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
  await until(ana, (s) => s.kind === 'rejected');
  assert.equal(hub.store.activeUsers().some((u) => u.role === 'guest'), false);

  // an invite not made from the Space (an administrator's) is refused while its only Space is deleted
  await owner.request('conv.delete', { convId: other.id });
  const gone = hub.guests.check(two.code);
  assert.match('error' in gone ? gone.error : '', /group that has been deleted/);

  await priya.request('conv.restore', { convId: sp.id });
  const back = hub.guests.check(inv.code);
  assert.match('error' in back ? back.error : '', /withdrawn/);
});

test('automations do not post into a deleted Space; restored, they are on as before', async () => {
  const { hub, owner, priya, ravi } = await office();
  const site = await owner.request('conv.create', { kind: 'space', name: 'Site', members: [me(priya), me(ravi)] });
  const log = await owner.request('conv.create', { kind: 'space', name: 'Approvals log', members: [me(priya)] });
  const rule = await owner.request('flow.save', { convId: site.id, name: 'Approved', graph: {
    trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'approved' },
    conditions: [],
    actions: [{ id: 'a1', kind: 'post', convId: log.id, text: 'Seen: {{message.text}}' }],
  } });
  const inLog = await owner.request('flow.save', { convId: log.id, name: 'Log rule', enabled: false, graph: {
    trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'never' },
    conditions: [],
    actions: [{ id: 'a1', kind: 'post', convId: null, text: 'x' }],
  } });
  const count = () => (hub.store.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conv_id = ? AND system IS NULL').get(log.id) as { n: number }).n;

  await owner.request('conv.delete', { convId: log.id });
  const before = count();
  await send(ravi, site.id, 'Valve list approved');
  await hub.flows.idle();
  assert.equal(count(), before, 'nothing was posted into the deleted Space');
  const runs = await owner.request('flow.runs', { id: rule.id });
  assert.match(JSON.stringify(runs[0]), /was deleted/);
  // an event from a deleted Space starts nothing
  hub.flows.onEvent({ kind: 'message.new', convId: log.id, messageId: 'x', authorId: me(priya) } as never);
  await hub.flows.idle();
  assert.equal((await owner.request('flow.runs', { id: inLog.id })).length, 0);

  // restored: both rules are there, on or off as they were, and the first posts again
  await owner.request('conv.restore', { convId: log.id });
  const state = hub.store.db.prepare('SELECT id, enabled FROM flows ORDER BY name').all() as Array<{ id: string; enabled: number }>;
  assert.deepEqual(state.map((f) => [f.id, f.enabled]), [[rule.id, 1], [inLog.id, 0]]);
  const posted = nextEvent<Message>(priya, 'msg.new', (m) => m.convId === log.id && m.body.startsWith('Seen:'));
  await send(ravi, site.id, 'Pipe rack approved');
  assert.equal((await posted).body, 'Seen: Pipe rack approved');
});
