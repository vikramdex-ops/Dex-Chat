// Guest invites are rate limited: how many one person makes in an hour, and how many codes one address tries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIdentity } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { CODES_PER_10_MIN, INVITES_PER_HOUR } from '../src/guests.ts';
import { office, until, me, cleanups } from './office.ts';

test('one person makes a limited number of guest invites in an hour; others are not held up', async () => {
  const { owner, priya, ravi } = await office();
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', members: [me(ravi)] });
  // a refused invite (no name) does not count
  await assert.rejects(priya.request('guests.inviteToSpace', { convId: sp.id, name: '', days: 30 }), /name/);
  for (let i = 0; i < INVITES_PER_HOUR; i++) await priya.request('guests.inviteToSpace', { convId: sp.id, name: `Guest ${i}`, days: 7 });
  await assert.rejects(priya.request('guests.inviteToSpace', { convId: sp.id, name: 'One more', days: 7 }), /several guest invites just now/);
  await assert.rejects(priya.request('guests.inviteDirect', { userIds: [me(priya)], name: 'One more', days: 7 }), /several guest invites just now/);
  // an administrator's own count is separate
  const mine = await owner.request('conv.create', { kind: 'space', name: 'Flare' });
  await owner.request('admin.guests.invite', { spaceIds: [mine.id], accessDays: 7, validDays: 7, uses: 1 });
});

test('one address tries a limited number of invite codes, right or wrong', async () => {
  const { hub, priya } = await office();
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack' });
  const inv = await priya.request('guests.inviteToSpace', { convId: sp.id, name: 'Ana Client', days: 30 });
  for (let i = 0; i < CODES_PER_10_MIN; i++) assert.match((hub.guests.check(`DEX-AAAAA-${String(i).padStart(5, '0')}`, '203.0.113.9') as { error: string }).error, /not valid/);
  assert.match((hub.guests.check(inv.code, '203.0.113.9') as { error: string }).error, /Too many invite codes/, 'the right code is not answered either');
  assert.ok('invite' in hub.guests.check(inv.code, '203.0.113.10'), 'another address is not held up');

  // the hub passes the caller's address: a flood of bad codes from here, then the good one is refused
  const tryCode = async (code: string) => {
    const g = new HubClient({ identity: createIdentity(), account: { username: 'ana', domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ANA-LAPTOP' } });
    cleanups.push(() => g.disconnect());
    g.setInvite(code);
    g.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
    await until(g, (s) => s.kind === 'rejected' || s.kind === 'ready');
    const s = g.state;
    g.disconnect();
    return s.kind === 'rejected' ? s.reason : 'ready';
  };
  for (let i = 0; i < CODES_PER_10_MIN; i++) assert.match(await tryCode(`DEX-BBBBB-${String(i).padStart(5, '0')}`), /not valid/);
  assert.match(await tryCode(inv.code), /Too many invite codes/);
});
