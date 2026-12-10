// A reply typed in a message notification (docs/NOTIFICATION-REPLY.md): it waits for the hub instead
// of failing, and Mark read reads up to that message only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliverWithRetry, newestId, readUpTo } from '../src/renderer/chat/deliver.ts';

const noSleep = async () => {};

test('an ordinary send tries three times, then fails; a refusal fails at once', async () => {
  let tries = 0;
  const r = await deliverWithRetry(async () => { tries++; throw new Error('not connected'); }, { hubBack: async () => {}, sleep: noSleep });
  assert.deepEqual(r, { ok: false, error: 'Not sent. The hub is unreachable.' });
  assert.equal(tries, 3);
  tries = 0;
  const refused = await deliverWithRetry(async () => { tries++; throw new Error('You cannot post here.'); }, { hubBack: async () => {}, sleep: noSleep });
  assert.deepEqual(refused, { ok: false, error: 'You cannot post here.' });
  assert.equal(tries, 1);
});

test('a reply from a notification waits for the hub: the person is told, and it goes when the hub is back', async () => {
  let up = false;
  let told = 0;
  let backs = 0;
  let release: () => void = () => {};
  const hubBack = () => new Promise<void>((r) => { backs++; release = () => { up = true; r(); }; });
  const p = deliverWithRetry(async () => { if (!up) throw new Error('not connected'); return 'saved'; }, { untilSent: () => { told++; }, hubBack, sleep: noSleep });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(told, 1);
  assert.equal(backs, 1, 'waiting for the hub, not failing');
  release();
  assert.deepEqual(await p, { ok: true, saved: 'saved' });
});

test('Mark read reads up to that message: newer messages stay unread', () => {
  const c = { id: 'dm', unread: 3, mentions: 1, lastReadId: 'a0001', lastMessage: { id: 'a0009' } };
  assert.deepEqual(readUpTo(c, 'a0005'), { ...c, lastReadId: 'a0005' });
  assert.deepEqual(readUpTo(c, 'a0009'), { ...c, unread: 0, mentions: 0, lastReadId: 'a0009' });
  assert.equal(readUpTo({ ...c, lastReadId: 'a0009' }, 'a0005'), null, 'already read that far');
  // a newer side-track reply keeps the counts; marking read up to the newest reply clears them
  assert.deepEqual(readUpTo({ ...c, lastReplyId: 'a0012' }, 'a0009'), { ...c, lastReplyId: 'a0012', lastReadId: 'a0009' });
  assert.deepEqual(readUpTo({ ...c, lastReplyId: 'a0012' }, 'a0012'), { ...c, lastReplyId: 'a0012', unread: 0, mentions: 0, lastReadId: 'a0012' });
  assert.equal(newestId({ lastMessage: { id: 'a0009' }, lastReplyId: 'a0012' }), 'a0012');
  assert.equal(newestId({ lastMessage: { id: 'a0009' } }), 'a0009', 'an older hub tells no reply');
  assert.equal(newestId({ lastMessage: null, lastReplyId: null }), null);
});
