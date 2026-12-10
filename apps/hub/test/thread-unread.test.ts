// Side-track replies count as unread like any message: for whom, how they are read, and what a hub
// from before this does with the replies it already holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createIdentity } from '@dex/core';
import type { Conversation } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { Hub } from '../src/hub.ts';
import { cleanups, office, until, nextEvent, me, send } from './office.ts';

const conv = async (c: HubClient, id: string) => (await c.request('conv.list')).find((x) => x.id === id)!;

test('a side-track reply is unread for the others, never for its writer, and is read with its conversation', async () => {
  const { owner, priya, ravi } = await office();
  const space = await owner.request('conv.create', { kind: 'space', name: 'Checking', members: [me(priya), me(ravi)] });
  const root = await send(owner, space.id, 'Rev B is in');
  for (const c of [priya, ravi]) await c.request('conv.read', { convId: space.id, messageId: root.id });

  // the others hear the new count at once
  const counted = nextEvent<Conversation>(ravi, 'conv.updated', (c) => c.id === space.id && c.unread === 1);
  const reply = await send(priya, space.id, 'On it', root.id);
  const seen = await counted;
  assert.equal(seen.lastReplyId, reply.id, 'the newest reply, to read up to');
  assert.equal((await conv(owner, space.id)).unread, 1);
  assert.equal((await conv(priya, space.id)).unread, 0, 'your own reply is never unread');
  assert.equal((await conv(priya, space.id)).lastReplyId, reply.id, 'the same in the list as in a single view');

  // a mention in a reply counts as one for you
  const mention = await send(priya, space.id, `<@${me(ravi)}> please check the supports`, root.id);
  const r = await conv(ravi, space.id);
  assert.deepEqual([r.unread, r.mentions], [2, 1]);

  // reading the conversation up to its newest reply reads them all
  const read = await ravi.request('conv.read', { convId: space.id, messageId: mention.id });
  assert.deepEqual([read.unread, read.mentions], [0, 0]);

  // mark unread from a message: what came after it is unread again, replies included; what came before stays read
  const later = await send(owner, space.id, 'Isos follow tomorrow');
  const after = await send(owner, space.id, 'and the MTO', root.id);
  await ravi.request('conv.read', { convId: space.id, messageId: after.id });
  const again = await ravi.request('conv.markUnread', { convId: space.id, messageId: later.id });
  assert.equal(again.unread, 2);
  assert.equal(again.lastReadId, mention.id);
});

test('reading at the newest message of the conversation reads the replies after it (what an app from before replies counted sends)', async () => {
  const { owner, priya } = await office();
  const space = await owner.request('conv.create', { kind: 'space', name: 'Older apps', members: [me(priya)] });
  const root = await send(owner, space.id, 'Root');
  const newest = await send(owner, space.id, 'Newest in the conversation');
  const reply = await send(owner, space.id, 'A reply after it', root.id);
  const read = await priya.request('conv.read', { convId: space.id, messageId: newest.id });
  assert.deepEqual([read.unread, read.lastReadId], [0, reply.id]);
  // not when the message read is not the newest: what came after it stays unread
  const later = await send(owner, space.id, 'Later', root.id);
  await send(owner, space.id, 'Newer still');
  const partly = await priya.request('conv.read', { convId: space.id, messageId: later.id });
  assert.equal(partly.unread, 1);
  // a reply read from its notification reads up to that reply only
  const r1 = await send(owner, space.id, 'r1', root.id);
  await send(owner, space.id, 'r2', root.id);
  assert.equal((await priya.request('conv.read', { convId: space.id, messageId: r1.id })).unread, 1);
  // Mark read on one notification (exact): the newest message only, a newer reply in an older side-track stays unread
  const top = await send(owner, space.id, 'Newest again');
  const older = await send(owner, space.id, 'reply in the older side-track', root.id);
  const exact = await priya.request('conv.read', { convId: space.id, messageId: top.id, exact: true });
  assert.deepEqual([exact.unread, exact.lastReadId], [1, top.id], 'r2 is before it and read; the later reply is not');
  assert.equal(exact.lastReplyId, older.id);
});

test('a deleted reply stops counting; a muted conversation counts the same (the apps decide what to show)', async () => {
  const { owner, priya, ravi } = await office();
  const space = await owner.request('conv.create', { kind: 'space', name: 'Piping', members: [me(priya), me(ravi)] });
  const root = await send(owner, space.id, 'Line list');
  await priya.request('conv.read', { convId: space.id, messageId: root.id });
  const reply = await send(ravi, space.id, 'Missing line 12', root.id);
  assert.equal((await conv(priya, space.id)).unread, 1);
  const gone = nextEvent<Conversation>(priya, 'conv.updated', (c) => c.id === space.id && c.unread === 0);
  await ravi.request('msg.delete', { messageId: reply.id });
  const after = await gone;
  assert.equal(after.lastReplyId, null, 'no reply left to read up to');

  await priya.request('conv.mute', { convId: space.id, muted: true });
  await send(ravi, space.id, 'Found it', root.id);
  const muted = await conv(priya, space.id);
  assert.deepEqual([muted.muted, muted.unread], [true, 1]);
});

test('a guest counts side-track replies in their Space like anyone, and reads them the same way', async () => {
  const { hub, owner, priya } = await office();
  const project = await owner.request('conv.create', { kind: 'space', name: 'Client P-12', members: [me(priya)] });
  const inv = await owner.request('admin.guests.invite', { spaceIds: [project.id], accessDays: 30, validDays: 7, uses: 1 });
  const guest = new HubClient({ identity: createIdentity(), account: { username: 'ana', domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ANA-LAPTOP' } });
  cleanups.push(() => guest.disconnect());
  guest.setInvite(inv.code);
  guest.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
  await until(guest, (s) => s.kind === 'ready');
  const root = await send(guest, project.id, 'Can you share the GA?');
  const reply = await send(priya, project.id, 'Attached tomorrow', root.id);
  const seen = await conv(guest, project.id);
  assert.deepEqual([seen.unread, seen.lastReplyId], [1, reply.id]);
  assert.equal((await guest.request('conv.read', { convId: project.id, messageId: reply.id })).unread, 0);
});

test('a phone is not told again about a reply already read', async () => {
  const { hub, owner, priya } = await office();
  const space = await owner.request('conv.create', { kind: 'space', name: 'Phones', members: [me(priya)] });
  const root = await send(owner, space.id, 'Start');
  const missed = (hub as unknown as { missed: { list(u: string, after: unknown): { items: Array<{ id: string }> } } }).missed;
  const read = await send(owner, space.id, 'read already', root.id);
  const unread = await send(owner, space.id, 'not yet read', root.id);
  await priya.request('conv.read', { convId: space.id, messageId: read.id });
  assert.deepEqual(missed.list(me(priya), root.id).items.map((i) => i.id), [unread.id]);
});

test('upgrading a hub from before: the replies it holds stay read, new ones count', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexthread-'));
  const opts = { dataDir: dir, port: 0, host: '127.0.0.1', discoveryPort: false, updates: false, holidaySeed: false } as const;
  let hub = new Hub(opts);
  await hub.start();
  const clients: HubClient[] = [];
  cleanups.push(async () => { for (const c of clients) c.disconnect(); await hub.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const join = async (username: string) => {
    const identity = createIdentity();
    const c = new HubClient({ identity, account: { username, domain: 'DEX', displayName: username, hostname: `${username}-pc` } });
    clients.push(c);
    c.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
    await until(c, (s) => s.kind === 'ready' || s.kind === 'pending');
    return { c, identity };
  };
  const owner = (await join('vikram')).c;
  const ravi = await join('ravi');
  await owner.request('admin.decide', { deviceId: ravi.identity.deviceId, approve: true });
  await until(ravi.c, (s) => s.kind === 'ready');
  const space = await owner.request('conv.create', { kind: 'space', name: 'Old threads', members: [me(ravi.c)] });
  const root = await send(owner, space.id, 'Root');
  await ravi.c.request('conv.read', { convId: space.id, messageId: root.id });
  const old1 = await send(owner, space.id, 'old reply', root.id);
  await send(owner, space.id, 'top-level, unread');
  await send(owner, space.id, 'old reply after the unread one', root.id);
  const raviId = me(ravi.c);
  const ownerId = me(owner);
  for (const c of clients) c.disconnect();
  await hub.stop();

  // the database as a hub from before this change left it: no baseline, no index for it
  const db = new DatabaseSync(path.join(dir, 'hub.db'));
  db.exec("DELETE FROM meta WHERE key = 'replies_unread_after'; DROP INDEX IF EXISTS idx_messages_conv_id");
  // and a hub from before counted only the top-level message
  const lastRead = (db.prepare('SELECT last_read_id FROM conv_members WHERE conv_id = ? AND user_id = ?').get(space.id, raviId) as { last_read_id: string }).last_read_id;
  assert.equal(lastRead, root.id);
  db.close();

  hub = new Hub(opts);
  await hub.start();
  const m = (hub as unknown as { messaging: { view(c: unknown, u: string): Conversation; conv(id: string): unknown; sendAs(...a: unknown[]): unknown } }).messaging;
  const users = (hub as unknown as { store: { activeUsers(): Array<{ id: string }> } }).store.activeUsers();
  assert.equal(m.view(m.conv(space.id), raviId).unread, 1, 'only the top-level message, as before the upgrade');
  m.sendAs(users.find((u) => u.id === ownerId)!, m.conv(space.id), 'new reply', root.id, [], 'new-1', {});
  assert.equal(m.view(m.conv(space.id), raviId).unread, 2, 'a reply after the upgrade counts');
  // once set, the baseline does not move on later starts
  await hub.stop();
  hub = new Hub(opts);
  await hub.start();
  const m2 = (hub as unknown as { messaging: typeof m }).messaging;
  assert.equal(m2.view(m2.conv(space.id), raviId).unread, 2);
  assert.ok(old1.id < m2.view(m2.conv(space.id), raviId).lastReplyId!);
});
