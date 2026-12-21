// Guests of two companies in one Space read each other there, and that is all: neither can message or
// call the other on the side, in a one-to-one or a group, also not in a Direct from before this rule.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createIdentity } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { office, until, me, send, cleanups } from './office.ts';

after(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

const NO = /another company/;
type Office = Awaited<ReturnType<typeof office>>;

async function guest(o: Office, convId: string, name: string, company?: string): Promise<HubClient> {
  const { code } = await o.priya.request('guests.inviteToSpace', { convId, name, days: 30, ...(company ? { company } : {}) });
  const g = new HubClient({ identity: createIdentity(), account: { username: name.toLowerCase(), domain: 'OUT', displayName: name, hostname: `${name}-pc` } });
  cleanups.push(() => g.disconnect());
  g.setInvite(code);
  g.connect({ host: '127.0.0.1', port: o.hub.port, fp: o.hub.fingerprint });
  await until(g, (s) => s.kind === 'ready');
  return g;
}

async function setting() {
  const o = await office();
  const sp = await o.priya.request('conv.create', { kind: 'space', name: 'Pipe rack', private: true, members: [me(o.ravi)] });
  return { o, sp, ana: await guest(o, sp.id, 'Ana', 'Client Co'), bo: await guest(o, sp.id, 'Bo', 'Steel Works'), cy: await guest(o, sp.id, 'Cy', ' client  CO ') };
}
const direct = (c: HubClient, ...members: string[]) => c.request('conv.create', { kind: 'direct', members });

test('a guest starts no Direct with a guest of another company, alone or in a group', async () => {
  const { o, sp, ana, bo, cy } = await setting();
  await assert.rejects(direct(ana, me(bo)), NO);
  await assert.rejects(direct(ana, me(bo), me(o.priya)), NO, 'someone from the office in it does not make it allowed');
  await assert.rejects(direct(ana, me(cy), me(bo)), NO);
  assert.equal((await bo.request('conv.list')).length, 1, 'none of it happened');

  // the office, and their own company however it was typed
  await send(ana, (await direct(ana, me(o.priya))).id, 'to the office');
  await send(ana, (await direct(ana, me(cy))).id, 'to a colleague');
  await send(ana, (await direct(ana, me(cy), me(o.ravi))).id, 'to both');
  // the shared Space stays as it is
  await send(ana, sp.id, 'in the Space');
});

test('no company on the invite counts as another company, also between two such guests', async () => {
  const { o, sp, ana } = await setting();
  const dee = await guest(o, sp.id, 'Dee');
  const eli = await guest(o, sp.id, 'Eli');
  await assert.rejects(direct(dee, me(ana)), NO);
  await assert.rejects(direct(ana, me(dee)), NO);
  await assert.rejects(direct(dee, me(eli)), NO);
});

test('a group the office made with both companies works while someone from the office is in it', async () => {
  const { o, ana, bo } = await setting();
  const group = await direct(o.priya, me(ana), me(bo));
  const m = await send(ana, group.id, 'hello both');
  assert.equal((await direct(ana, me(o.priya), me(bo))).id, group.id, 'and opens again');
  await o.priya.request('conv.leave', { convId: group.id });
  await assert.rejects(send(ana, group.id, 'now alone'), NO);
  await assert.rejects(ana.request('msg.edit', { messageId: m.id, body: 'now alone' }), NO);
  await assert.rejects(ana.request('room.start', { convId: group.id, video: false }), NO);
});

test('a Direct two companies already had is closed for sending, forwarding and calling; it can still be read', async () => {
  const { o, sp, ana, bo } = await setting();
  // as an older hub left it
  const db = o.hub.store.db;
  const now = Date.now();
  db.prepare(`INSERT INTO conversations (id, kind, private, direct_key, created_by, created_at) VALUES ('old-direct', 'direct', 1, ?, ?, ?)`).run([me(ana), me(bo)].sort().join(','), me(ana), now);
  for (const u of [me(ana), me(bo)]) db.prepare('INSERT INTO conv_members (conv_id, user_id, joined_at) VALUES (?, ?, ?)').run('old-direct', u, now);
  assert.equal((await direct(bo, me(ana))).id, 'old-direct');
  await assert.rejects(send(bo, 'old-direct', 'hi'), NO);
  await assert.rejects(bo.request('room.start', { convId: 'old-direct', video: false }), NO);
  const m = await send(bo, sp.id, 'in the Space');
  await assert.rejects(bo.request('msg.forward', { messageId: m.id, convIds: ['old-direct'] }), NO);
  assert.equal((await bo.request('msg.list', { convId: 'old-direct' })).messages.length, 0);
});

test('nor through a note, a whiteboard, a pointer or a call that was already running there', async () => {
  const { o, ana, bo } = await setting();
  const group = await direct(o.priya, me(ana), me(bo));
  const note = await ana.request('note.save', { convId: group.id, title: 'Shared', body: 'with the office here' });
  const board = await ana.request('board.create', { convId: group.id, title: 'Sketch' });
  const text = { t: 'text' as const, id: 'x1', color: '#000000', x: 1, y: 1, size: 16, text: 'hi' };
  await ana.request('board.draw', { boardId: board.id, op: text });
  const room = await ana.request('room.start', { convId: group.id, video: false });
  await o.priya.request('conv.leave', { convId: group.id });

  await assert.rejects(bo.request('note.save', { id: note.id, title: 'Shared', body: 'alone now' }), NO);
  await assert.rejects(bo.request('note.save', { convId: group.id, title: 'New', body: 'alone now' }), NO);
  await assert.rejects(bo.request('board.create', { convId: group.id, title: 'alone now' }), NO);
  await assert.rejects(bo.request('board.rename', { boardId: board.id, title: 'alone now' }), NO);
  await assert.rejects(bo.request('board.draw', { boardId: board.id, op: { ...text, id: 'x2' } }), NO);
  await assert.rejects(bo.request('room.join', { roomId: room.id }), NO);
  await assert.rejects(bo.request('room.start', { convId: group.id, video: false }), NO);
  const asked: unknown[] = [];
  ana.on('event', (name: string, data: unknown) => { if (name === 'point.invite') asked.push(data); });
  await bo.request('point.join', { surface: `board:${board.id}`, convId: group.id, invite: true, name: 'alone now' });
  await bo.request('ping'); // the hub has answered after it
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(asked, []);
  // still readable, and a note of their own is theirs
  assert.equal((await bo.request('note.get', { id: note.id })).body, 'with the office here');
  await bo.request('note.save', { title: 'Mine', body: 'private' });
});
