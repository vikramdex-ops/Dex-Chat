// Side-track replies count as unread (thread-unread.test.ts). Not for people who are no longer in the
// conversation: the former members of a deleted Space, and a guest whose access to it has ended.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createIdentity } from '@dex/core';
import type { Conversation } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { office, until, nextEvent, me, send, cleanups } from './office.ts';

after(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const prefs = { notifyFor: 'all', showPreviews: true, quietFrom: null, quietTo: null, zone: 'Asia/Kolkata', silent: false } as never;

/** A push service that counts what it is sent, and a subscription to it. */
async function phone() {
  const got = { n: 0 };
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => { got.n++; res.writeHead(201).end(); }); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const keys = { p256dh: Buffer.from(await crypto.subtle.exportKey('raw', ua.publicKey)).toString('base64url'), auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url') };
  const subscribe = async (c: HubClient) => {
    await c.request('push.subscribe', { endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/push`, keys, prefs });
    await c.request('push.active', { active: false });
  };
  const wait = async (n: number) => { for (let i = 0; i < 40 && got.n < n; i++) await sleep(150); return got.n; };
  return { got, subscribe, wait };
}

/** Does this person hear of this conversation in the next while? */
function hears(c: HubClient, convId: string, ms = 2500): Promise<boolean> {
  return Promise.race([
    nextEvent<Conversation>(c, 'conv.updated', (x) => x.id === convId).then(() => true, () => false),
    sleep(ms).then(() => false),
  ]);
}

test('a guest whose access to a conversation ended hears nothing of the replies there: no count, no update, no notification', async () => {
  const o = await office({ webPush: { allowLocal: true } });
  const { hub, priya } = o;
  const a = await priya.request('conv.create', { kind: 'space', name: 'Space A', private: true });
  const b = await priya.request('conv.create', { kind: 'space', name: 'Space B', private: true });
  const ana = new HubClient({ identity: createIdentity(), account: { username: 'ana', domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ANA-LAPTOP' } });
  cleanups.push(() => ana.disconnect());
  ana.setInvite((await priya.request('guests.inviteToSpace', { convId: a.id, name: 'Ana Client', days: 7 })).code);
  ana.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
  await until(ana, (s) => s.kind === 'ready');
  const anaId = me(ana);
  await priya.request('conv.addMembers', { convId: b.id, userIds: [anaId] });
  const rootA = await send(priya, a.id, 'Rev B is in');
  const rootB = await send(priya, b.id, 'Minutes attached');
  for (const [c, m] of [[a, rootA], [b, rootB]] as const) await ana.request('conv.read', { convId: c.id, messageId: m.id });
  const p = await phone();
  await p.subscribe(ana);

  // her access to A ends; she keeps B, and stays signed in
  await priya.request('guests.end', { userId: anaId, convId: a.id });
  assert.equal(ana.state.kind, 'ready');
  const heard = hears(ana, a.id);
  await send(priya, a.id, 'A reply she must not hear of', rootA.id);
  await send(priya, a.id, `<@${anaId}> nor this one`, rootA.id);
  assert.equal(await heard, false, 'no conv.updated');
  assert.equal(p.got.n, 0, 'no notification');
  const list = await ana.request('conv.list');
  assert.deepEqual(list.map((c) => c.id), [b.id]);
  assert.equal(list[0].unread, 0);
  await assert.rejects(ana.request('msg.list', { convId: a.id, parentId: rootA.id }));
  // the conversation she is still in works as ever: the reply is counted, and her phone hears of it
  const reply = await send(priya, b.id, 'Please confirm', rootB.id);
  assert.equal(await p.wait(1), 1);
  const still = (await ana.request('conv.list'))[0];
  assert.deepEqual([still.unread, still.lastReplyId], [1, reply.id]);
});

test('a deleted Space gives the people who were in it no unread count and no notification for replies', async () => {
  const o = await office({ webPush: { allowLocal: true } });
  const { hub, owner, priya, ravi } = o;
  const space = await owner.request('conv.create', { kind: 'space', name: 'Closed job', private: true, members: [me(priya), me(ravi)] });
  const root = await send(owner, space.id, 'Final issue');
  const p = await phone();
  await p.subscribe(priya);
  await send(owner, space.id, 'One reply while it stands', root.id);
  assert.equal(await p.wait(1), 1, 'while it stands, a reply is notified');
  assert.equal((await priya.request('conv.list')).find((c) => c.id === space.id)!.unread, 2);

  await owner.request('conv.delete', { convId: space.id });
  // nothing new is taken, a reply included
  await assert.rejects(send(ravi, space.id, 'Too late', root.id));
  // and if one were written all the same (an automation caught mid-run), nobody is told and nothing is counted
  const heard = Promise.all([hears(priya, space.id), hears(ravi, space.id)]);
  hub.store.db.prepare('INSERT INTO messages (id, conv_id, author_id, body, created_at, parent_id) VALUES (?, ?, ?, ?, ?, ?)').run(`${root.id.slice(0, 10)}ZZZZZZZZZZZZZZZZ`, space.id, me(owner), `<@${me(priya)}> late`, Date.now(), root.id);
  (hub.messaging as unknown as { pushConv(id: string): void }).pushConv(space.id);
  assert.deepEqual(await heard, [false, false], 'no conv.updated');
  assert.equal(p.got.n, 1, 'no notification');
  for (const c of [priya, ravi]) {
    const list = await c.request('conv.list');
    assert.ok(!list.some((x) => x.id === space.id));
    assert.equal(list.reduce((n, x) => n + x.unread, 0), 0);
  }
});
