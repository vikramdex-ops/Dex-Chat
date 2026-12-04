import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Message, NibCard } from '@dex/core';
import { office, me, nextClientId } from './office.ts';
import { localDate } from '../src/work.ts';

async function setup() {
  const o = await office();
  // every day a working day, 09:45 to 18:00, so ages and the offer do not depend on when the test runs
  await o.owner.request('admin.nib.set', { workdays: [0, 1, 2, 3, 4, 5, 6], startPromptAt: '09:45', wrapAt: '18:00', digestAt: '19:00', followUpAt: '21:00' });
  const dm = await o.priya.request('conv.create', { kind: 'direct', members: [me(o.ravi)] });
  const send = (c: typeof o.priya, convId: string, body: string, parentId?: string) => c.request('msg.send', { convId, body, clientId: nextClientId(), ...(parentId ? { parentId } : {}) });
  return { ...o, dm, send };
}

test('waiting on: the asker and the person asked see it, nobody else; a reply clears it; one nudge a day', async () => {
  const { priya, ravi, owner, dm, send } = await setup();
  const q = await send(priya, dm.id, 'Is the GA for P-12 ready?');
  // only your own messages
  await assert.rejects(ravi.request('waiting.mark', { messageId: q.id }), /your own messages/);
  const item = await priya.request('waiting.mark', { messageId: q.id });
  assert.deepEqual(item.asked.map((p) => p.id), [me(ravi)], 'a Direct of two asks the other person');
  assert.equal(item.preview, 'Is the GA for P-12 ready?');
  assert.equal((await priya.request('waiting.list')).mine.length, 1);
  assert.equal((await ravi.request('waiting.list')).asked.length, 1);
  const others = await owner.request('waiting.list');
  assert.equal(others.mine.length + others.asked.length, 0, 'nobody else sees it');
  // one nudge a working day
  const n = await priya.request('waiting.nudge', { messageId: q.id });
  assert.equal(n.nudgedToday, true);
  assert.equal(n.canNudge, false);
  await assert.rejects(priya.request('waiting.nudge', { messageId: q.id }), /today already/);
  await assert.rejects(ravi.request('waiting.nudge', { messageId: q.id }), /not on your Waiting list/);
  // Ravi answers in the Direct: gone from both lists
  await send(ravi, dm.id, 'Tomorrow morning.');
  assert.equal((await priya.request('waiting.list')).mine.length, 0);
  assert.equal((await ravi.request('waiting.list')).asked.length, 0);
});

test('waiting on in a Space: @mentions are asked; a ✔ from someone asked or a side-track reply clears it', async () => {
  const { priya, ravi, owner, send } = await setup();
  const space = await priya.request('conv.create', { kind: 'space', name: 'P-12 piping', members: [me(ravi), me(owner)] });
  const q = await send(priya, space.id, `<@${me(ravi)}> can you check the MTO?`);
  const item = await priya.request('waiting.mark', { messageId: q.id });
  assert.deepEqual(item.asked.map((p) => p.id), [me(ravi)]);
  assert.equal((await owner.request('waiting.list')).asked.length, 0, 'not asked, not shown');
  await owner.request('msg.react', { messageId: q.id, emoji: '✅', on: true });
  assert.equal((await priya.request('waiting.list')).mine.length, 1, 'a ✔ from someone not asked does not answer it');
  await ravi.request('msg.react', { messageId: q.id, emoji: '✅', on: true });
  assert.equal((await priya.request('waiting.list')).mine.length, 0);
  // nobody named: only the asker's list; any side-track reply answers it
  const q2 = await send(priya, space.id, 'Anyone know where the old spec sheet went?');
  const i2 = await priya.request('waiting.mark', { messageId: q2.id });
  assert.deepEqual(i2.asked, []);
  assert.equal((await ravi.request('waiting.list')).asked.length, 0);
  await send(owner, space.id, 'In the archive folder.', q2.id);
  assert.equal((await priya.request('waiting.list')).mine.length, 0);
});

test('not mine, Got it, and a deleted message leave the lists', async () => {
  const { priya, ravi, dm, send } = await setup();
  const q = await send(priya, dm.id, 'Who has the stress isometrics?');
  await priya.request('waiting.mark', { messageId: q.id });
  await ravi.request('waiting.notMine', { messageId: q.id });
  assert.equal((await ravi.request('waiting.list')).asked.length, 0);
  const mine = (await priya.request('waiting.list')).mine[0];
  assert.equal(mine.asked[0].notMine, true, 'the asker sees it is not theirs');
  assert.equal(mine.canNudge, false);
  await priya.request('waiting.clear', { messageId: q.id });
  assert.equal((await priya.request('waiting.list')).mine.length, 0);
  // a deleted message is not listed
  const q2 = await send(priya, dm.id, 'And the supports list?');
  await priya.request('waiting.mark', { messageId: q2.id });
  await priya.request('msg.delete', { messageId: q2.id });
  assert.equal((await priya.request('waiting.list')).mine.length, 0);
});

test('Nib offers once to track a Direct question left unanswered for two working hours', async () => {
  const { hub, priya, ravi, dm, send } = await setup();
  const q = await send(priya, dm.id, 'Can you send me the nozzle loads?');
  await priya.request('waiting.question', { messageId: q.id });
  // a question Ravi answered is not offered
  const q2 = await send(priya, dm.id, 'Is Meera in today?');
  await priya.request('waiting.question', { messageId: q2.id });
  // tomorrow at 17:00: well over two working hours (tomorrow alone has more), whenever the test runs
  const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(17, 0, 0, 0);
  hub.nib.setClock(d.getTime());
  assert.equal(hub.nib.todayDate(), localDate(d.getTime()));
  await send(ravi, dm.id, 'No, she is on site.');
  // Ravi answered after both, so neither is offered
  hub.waiting.tick(d.getTime());
  const nib = await priya.request('nib.me');
  let offers = (await priya.request('msg.list', { convId: nib.convId! })).messages.filter((x: Message) => x.nib?.kind === 'waiting');
  assert.equal(offers.length, 0);
  // a new question, left unanswered
  const q3 = await send(priya, dm.id, 'Which revision of the GA did the client approve?');
  await priya.request('waiting.question', { messageId: q3.id });
  hub.nib.setClock(null);
  const later = new Date(); later.setDate(later.getDate() + 2); later.setHours(17, 0, 0, 0);
  hub.nib.setClock(later.getTime());
  hub.waiting.tick(later.getTime());
  hub.waiting.tick(later.getTime() + 60_000);
  offers = (await priya.request('msg.list', { convId: nib.convId! })).messages.filter((x: Message) => x.nib?.kind === 'waiting');
  assert.equal(offers.length, 1, 'offered once');
  const card = await priya.request('nib.card', { kind: 'waiting', ref: q3.id }) as Extract<NibCard, { kind: 'waiting' }>;
  assert.deepEqual(card.ask, { messageId: q3.id, convId: dm.id, askedId: me(ravi), tracked: false });
  await assert.rejects(ravi.request('nib.card', { kind: 'waiting', ref: q3.id }), /not for you/);
  await priya.request('waiting.mark', { messageId: q3.id });
  assert.equal((await priya.request('nib.card', { kind: 'waiting', ref: q3.id }) as Extract<NibCard, { kind: 'waiting' }>).ask?.tracked, true);
  hub.nib.setClock(null);
});
