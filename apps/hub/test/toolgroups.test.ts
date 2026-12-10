// Tool notices for tools that sign people in by email, in groups (docs/TOOL-NOTICES.md "Groups"):
// Dexterity One's notices (I1). A burst of one group within two minutes is one card; each person can
// turn a group off in Preferences, and the tool is told "muted", a success it does not retry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import type { Message } from '@dex/core';
import type { Hub } from '../src/hub.ts';
import type { NoticeAnswer } from '../src/toolnotices.ts';
import { office } from './office.ts';

function notify(hub: Hub, token: string, payload: unknown): Promise<{ status: number; body: NoticeAnswer }> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(payload));
    const r = https.request({ host: '127.0.0.1', port: hub.port, path: '/api/bot/notify', method: 'POST', rejectUnauthorized: false,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': data.length } }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(b) as NoticeAnswer }));
    });
    r.on('error', reject); r.end(data);
  });
}
type Client = Awaited<ReturnType<typeof office>>['priya'];
const fromOne = async (c: Client) => {
  const convId = (await c.request('nib.me')).convId!;
  return (await c.request('msg.list', { convId })).messages.map((m: Message) => m.body ?? '').filter((b) => b.startsWith('**Dexterity One**'));
};
const moved = (n: number, extra: Record<string, unknown> = {}) => ({
  to: ['priya@dexterity.example'], key: `checkprint:${n}:moved`, kind: 'review', from: 'ravi@dexterity.example',
  title: `ISO-100${n} rev B`, link: { title: 'Open in Dexterity One', url: `https://one.office.lan/#doc/${n}` },
  group: { name: 'Check prints', title: '{n} check prints moved to you' }, ...extra,
});

test('a person is found by the email the Directory has for them; an unknown or shared email is unknown', async () => {
  const { hub, owner } = await office();
  const { token } = await owner.request('admin.bots.create', { name: 'Dexterity One' });
  const p = (await owner.request('directory.list')).users;
  const id = (name: string) => p.find((u) => u.account.endsWith(`\\${name}`))!.id;
  await owner.request('admin.org.setProfile', { userId: id('priya'), email: 'Priya@Dexterity.example ' });
  const r = await notify(hub, token, { to: ['priya@dexterity.example', 'nobody@dexterity.example'], key: 'task:1:assigned', kind: 'task', title: 'Check ISO-1001' });
  assert.deepEqual(r.body.results.map((x) => [x.to, x.status, x.account]), [['priya@dexterity.example', 'delivered', 'dex\\priya'], ['nobody@dexterity.example', 'unknown', undefined]]);
  // the same email on two people names nobody
  await owner.request('admin.org.setProfile', { userId: id('ravi'), email: 'priya@dexterity.example' });
  assert.deepEqual((await notify(hub, token, { to: ['priya@dexterity.example'], key: 'task:2:assigned', title: 'x' })).body.unknown, ['priya@dexterity.example']);
});

test('several notices of one group within two minutes are one card; later ones start a new card', async () => {
  const { hub, owner, priya } = await office();
  let now = Date.now();
  hub.nib.setClock(now);
  const { token } = await owner.request('admin.bots.create', { name: 'Dexterity One' });
  const users = (await owner.request('directory.list')).users;
  await owner.request('admin.org.setProfile', { userId: users.find((u) => u.account.endsWith('\\priya'))!.id, email: 'priya@dexterity.example' });
  await owner.request('admin.org.setProfile', { userId: users.find((u) => u.account.endsWith('\\ravi'))!.id, email: 'ravi@dexterity.example' });

  assert.equal((await notify(hub, token, moved(1))).body.delivered, 1);
  assert.deepEqual(await fromOne(priya), ['**Dexterity One** · Review · from Ravi\n**ISO-1001 rev B**\n[Open in Dexterity One](https://one.office.lan/#doc/1)']);
  now += 30_000; hub.nib.setClock(now);
  assert.equal((await notify(hub, token, moved(2))).body.delivered, 1);
  now += 30_000; hub.nib.setClock(now);
  assert.equal((await notify(hub, token, moved(3))).body.delivered, 1);
  assert.deepEqual(await fromOne(priya), [[
    '**Dexterity One** · Review', '**3 check prints moved to you**',
    '- [ISO-1001 rev B](https://one.office.lan/#doc/1) · from Ravi',
    '- [ISO-1002 rev B](https://one.office.lan/#doc/2) · from Ravi',
    '- [ISO-1003 rev B](https://one.office.lan/#doc/3) · from Ravi',
  ].join('\n')], 'one card, rewritten');
  // the same key again is still a duplicate, not a fourth line
  assert.equal((await notify(hub, token, moved(3))).body.duplicates, 1);
  // another group, or a quiet spell, is a card of its own
  assert.equal((await notify(hub, token, { ...moved(4), key: 'task:4:assigned', kind: 'task', group: { name: 'Tasks', title: '{n} tasks for you' } })).body.delivered, 1);
  now += 3 * 60_000; hub.nib.setClock(now);
  assert.equal((await notify(hub, token, moved(5))).body.delivered, 1);
  assert.equal((await fromOne(priya)).length, 3);
});

test('a person turns a group off: those notices stop, others still come, and the tool hears "muted"', async () => {
  const { hub, owner, priya } = await office();
  const { bot, token } = await owner.request('admin.bots.create', { name: 'Dexterity One' });
  const users = (await owner.request('directory.list')).users;
  await owner.request('admin.org.setProfile', { userId: users.find((u) => u.account.endsWith('\\priya'))!.id, email: 'priya@dexterity.example' });
  await owner.request('admin.org.setProfile', { userId: users.find((u) => u.account.endsWith('\\ravi'))!.id, email: 'ravi@dexterity.example' });
  await notify(hub, token, moved(1));
  await notify(hub, token, { ...moved(2), key: 'task:2:assigned', group: { name: 'Tasks', title: '{n} tasks for you' } });
  assert.deepEqual((await priya.request('me.toolNotices')).map((g) => [g.tool, g.group, g.muted]), [['Dexterity One', 'Check prints', false], ['Dexterity One', 'Tasks', false]]);

  await priya.request('me.toolNotices.mute', { botId: bot.id, group: 'Check prints', muted: true });
  const before = (await fromOne(priya)).length;
  const r = await notify(hub, token, { ...moved(9), key: 'checkprint:9:moved' });
  assert.deepEqual({ status: r.status, ok: r.body.ok, delivered: r.body.delivered, muted: r.body.muted, s: r.body.results[0].status }, { status: 200, ok: true, delivered: 0, muted: 1, s: 'muted' });
  assert.equal((await notify(hub, token, { ...moved(10), key: 'task:10:assigned', group: { name: 'Tasks', title: '{n} tasks for you' } })).body.delivered, 1);
  assert.equal((await fromOne(priya)).length, before, 'the task joined its group card; nothing new for check prints');
  // only groups the person has had can be switched
  await assert.rejects(priya.request('me.toolNotices.mute', { botId: bot.id, group: 'Payroll', muted: true }), /no such notices/);
  // a group is a name of up to 40 characters
  assert.equal((await notify(hub, token, { ...moved(11), group: { title: 'x' } })).status, 400);
});
