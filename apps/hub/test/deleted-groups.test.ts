// Deleting a Space hides it and erases nothing; who may open it afterwards and who may bring it back.
// And the project number as a field of the Space, with the one-time move out of names and descriptions.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { createIdentity, projectFromText } from '@dex/core';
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

function guest(o: Office, code: string): HubClient {
  const g = new HubClient({ identity: createIdentity(), account: { username: 'ana', domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ANA-LAPTOP' } });
  cleanups.push(() => g.disconnect());
  g.setInvite(code);
  g.connect({ host: '127.0.0.1', port: o.hub.port, fp: o.hub.fingerprint });
  return g;
}

const upload = (port: number, token: string, name: string, data: Buffer) => new Promise<{ id: string }>((resolve, reject) => {
  const r = https.request({ host: '127.0.0.1', port, path: `/files?name=${encodeURIComponent(name)}`, method: 'POST', rejectUnauthorized: false, headers: { authorization: `Bearer ${token}`, 'content-length': String(data.length) } }, (res) => {
    let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve(JSON.parse(s)));
  });
  r.on('error', reject); r.end(data);
});
const fetchStatus = (port: number, token: string, id: string) => new Promise<number>((resolve, reject) => {
  const r = https.request({ host: '127.0.0.1', port, path: `/files/${id}`, method: 'GET', rejectUnauthorized: false, headers: { authorization: `Bearer ${token}` } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
  r.on('error', reject); r.end();
});

test('deleting a Space hides it for everyone and erases nothing; people from the office who were in it read it, its owner or an administrator restores it', async () => {
  const o = await office();
  const { hub, owner, priya, ravi } = o;
  const meera = await staff(o, 'meera'); // never in the Space
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', private: true, members: [me(ravi)], project: 'P-12513' });
  const inv = await priya.request('guests.inviteToSpace', { convId: sp.id, name: 'Ana Client', days: 30 });
  const ana = guest(o, inv.code);
  await until(ana, (s) => s.kind === 'ready');
  const file = await upload(hub.port, priya.session!.fileToken, 'ISO-1001.pdf', Buffer.from('%PDF-1.4 iso'));
  await priya.request('msg.send', { convId: sp.id, body: 'Rev B attached, flange rating checked', clientId: 'd1', files: [file.id] });
  await send(ravi, sp.id, 'Noted');
  await owner.request('admin.compliance.hold', { kind: 'conv', targetId: sp.id, note: 'Matter 1' });
  const count = () => (hub.store.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conv_id = ?').get(sp.id) as { n: number }).n;
  const before = count();
  assert.equal(await fetchStatus(hub.port, ana.session!.fileToken, file.id), 200, 'the guest reads the file while in the Space');

  // only its owner or an administrator deletes it; the Office space never
  await assert.rejects(ravi.request('conv.delete', { convId: sp.id }), /Only the owner of this Space or an administrator/);
  await assert.rejects(meera.request('conv.delete', { convId: sp.id }), /not found/);
  await assert.rejects(ana.request('conv.delete', { convId: sp.id }), /Only the owner/);
  const everyone = (await owner.request('conv.list')).find((c) => c.everyone)!;
  await assert.rejects(owner.request('conv.delete', { convId: everyone.id }), /Only Spaces can be deleted/);

  await priya.request('conv.delete', { convId: sp.id });

  // gone from every list, from search, from joining and from posting
  for (const c of [priya, ravi, ana, owner]) assert.ok(!(await c.request('conv.list')).some((x) => x.id === sp.id));
  assert.equal((await ravi.request('search', { q: 'flange' })).messages.length, 0);
  await assert.rejects(send(ravi, sp.id, 'still here?'), /not found/);
  await assert.rejects(priya.request('msg.list', { convId: sp.id }), /not found/);
  await assert.rejects(ravi.request('conv.join', { convId: sp.id }), /not found/);
  await assert.rejects(priya.request('conv.addMembers', { convId: sp.id, userIds: [me(meera)] }), /not found/);
  await assert.rejects(priya.request('guests.inviteToSpace', { convId: sp.id, name: 'Bo', days: 7 }), /./);
  await assert.rejects(priya.request('conv.delete', { convId: sp.id }), /not found/);

  // nothing was erased, and the hold stays
  assert.equal(count(), before + 1, 'every message is there, plus the note that it was deleted');
  assert.equal((hub.store.db.prepare('SELECT COUNT(*) AS n FROM message_files WHERE conv_id = ?').get(sp.id) as { n: number }).n, 1);
  assert.ok((await owner.request('admin.compliance.get')).holds.some((h) => h.targetId === sp.id), 'a held Space stays held');
  assert.equal(hub.compliance.purge(Date.now() + 4000 * 86400_000), 0, 'and nothing of it is purged');

  // people from the office who were in it see it under Deleted groups and read it; an administrator who was not in it
  // sees that it was deleted and may restore it, without reading it (space-powers.test.ts); others see nothing
  const forAdmin = await owner.request('conv.deleted.list');
  assert.deepEqual(forAdmin.map((g) => [g.id, g.canRestore, g.canOpen]), [[sp.id, true, false]]);
  await assert.rejects(owner.request('conv.deleted.messages', { convId: sp.id }), /You were not in this group/);
  assert.equal(await fetchStatus(hub.port, owner.session!.fileToken, file.id), 404);
  for (const c of [priya, ravi]) {
    const list = await c.request('conv.deleted.list');
    assert.deepEqual(list.map((g) => g.id), [sp.id]);
    assert.equal(list[0].name, 'Pipe rack');
    assert.equal(list[0].project, 'P-12513');
    assert.equal(list[0].deletedBy, me(priya));
    assert.equal(list[0].canRestore, c !== ravi);
    assert.equal(list[0].canOpen, true);
    assert.ok(list[0].members.includes(me(ravi)) && list[0].members.includes(me(ana)));
    const msgs = (await c.request('conv.deleted.messages', { convId: sp.id })).messages as Message[];
    assert.ok(msgs.some((m) => m.body === 'Rev B attached, flange rating checked' && m.files.length === 1));
    assert.equal(msgs.at(-1)!.system?.kind, 'deleted');
    assert.deepEqual((await c.request('conv.deleted.files', { convId: sp.id })).map((f) => f.id), [file.id]);
    assert.equal(await fetchStatus(hub.port, c.session!.fileToken, file.id), 200);
  }
  assert.deepEqual(await meera.request('conv.deleted.list'), []);
  await assert.rejects(meera.request('conv.deleted.messages', { convId: sp.id }), /not found/);
  assert.equal(await fetchStatus(hub.port, meera.session!.fileToken, file.id), 404);

  // a guest or client who was in it: no list, no messages, no files
  assert.deepEqual(await ana.request('conv.deleted.list'), []);
  await assert.rejects(ana.request('conv.deleted.messages', { convId: sp.id }), /not found/);
  await assert.rejects(ana.request('conv.deleted.files', { convId: sp.id }), /not found/);
  await assert.rejects(ana.request('msg.list', { convId: sp.id }), /not found/);
  assert.equal(hub.files.canRead(me(ana), file.id), false);
  assert.equal(await fetchStatus(hub.port, ana.session!.fileToken, file.id), 404);

  // someone who was in it but does not own it cannot restore; nor can a guest or an outsider
  await assert.rejects(ravi.request('conv.restore', { convId: sp.id }), /Only the owner of this Space or an administrator can restore/);
  await assert.rejects(ana.request('conv.restore', { convId: sp.id }), /not found/);
  await assert.rejects(meera.request('conv.restore', { convId: sp.id }), /not found/);

  // an administrator restores it: as it was, people included
  const back = await owner.request('conv.restore', { convId: sp.id });
  assert.deepEqual([...back.members].sort(), [me(priya), me(ravi), me(ana)].sort());
  assert.equal(back.project, 'P-12513');
  assert.ok((await ravi.request('conv.list')).some((x) => x.id === sp.id));
  assert.ok((await ana.request('conv.list')).some((x) => x.id === sp.id));
  assert.deepEqual(await priya.request('conv.deleted.list'), []);
  await send(ravi, sp.id, 'back again');
  assert.equal((await ravi.request('search', { q: 'flange' })).messages.length, 1);
  await assert.rejects(ravi.request('conv.deleted.messages', { convId: sp.id }), /not found/);

  const audit = await owner.request('admin.audit', { limit: 50 });
  assert.ok(audit.some((e) => e.action === 'conv.delete' && e.actor === me(priya) && e.target === sp.id));
  assert.ok(audit.some((e) => e.action === 'conv.restore' && e.actor === me(owner) && e.target === sp.id));

  // an administrator who was never in it does not delete it
  await assert.rejects(owner.request('conv.delete', { convId: sp.id }), /not found/);
});

test('the project number is a field: set when a Space is made and in its details; older apps that send none still get one from the name', async () => {
  const { priya, ravi } = await office();
  const a = await priya.request('conv.create', { kind: 'space', name: 'Stress team', topic: 'Weekly', project: 'p-12513', members: [me(ravi)] });
  assert.equal(a.project, 'P-12513');
  assert.equal(a.topic, 'Weekly', 'the description is the description only');
  await assert.rejects(priya.request('conv.create', { kind: 'space', name: 'Bad', project: 'project twelve' }), /project number looks like/);
  // an app from before the field: the number it typed into the name is read
  const old = await priya.request('conv.create', { kind: 'space', name: 'J4410 Flare' });
  assert.equal(old.project, 'J4410');
  const plain = await priya.request('conv.create', { kind: 'space', name: 'Lunch' });
  assert.equal(plain.project, null);

  await assert.rejects(ravi.request('conv.update', { convId: a.id, project: 'P-99' }), /moderator|administrator/);
  assert.equal((await priya.request('conv.update', { convId: a.id, project: 'P-99' })).project, 'P-99');
  assert.equal((await priya.request('conv.update', { convId: a.id, name: 'Stress' })).project, 'P-99', 'a rename leaves it');
  assert.equal((await priya.request('conv.update', { convId: a.id, project: '' })).project, null);
  assert.equal((await ravi.request('conv.list')).find((c) => c.id === a.id)!.project, null);
  // an older app renames a plain Space to carry a number
  assert.equal((await priya.request('conv.update', { convId: plain.id, name: 'Lunch P-12' })).project, 'P-12');
});

test('Spaces from before the field: the number moves out of the front of the description, once, and the rest is left as it was', async () => {
  const { hub, priya } = await office();
  const db = hub.store.db;
  const mk = async (name: string, topic: string | null) => {
    const c = await priya.request('conv.create', { kind: 'space', name, project: null });
    db.prepare('UPDATE conversations SET topic = ?, project = NULL WHERE id = ?').run(topic, c.id);
    return c.id;
  };
  const front = await mk('Stress team', 'P-12513 · Weekly review, Thursdays');
  const only = await mk('Supports', 'P-700');
  const named = await mk('P-12 client', 'Client queries');
  const later = await mk('Flare', 'Queries about J4410 flare header');
  const meeting = await mk('Model review · meeting', 'Meeting 123-456-789');
  const none = await mk('Lunch', 'Where to eat');
  const row = (id: string) => { const r = db.prepare('SELECT project, topic FROM conversations WHERE id = ?').get(id) as { project: string | null; topic: string | null }; return [r.project, r.topic]; };

  assert.equal(hub.messaging.migrateProjects(), 0, 'a hub that has done it does not do it again');
  assert.equal(hub.messaging.migrateProjects(true), 4);
  assert.deepEqual(row(front), ['P-12513', 'Weekly review, Thursdays']);
  assert.deepEqual(row(only), ['P-700', null]);
  assert.deepEqual(row(named), ['P-12', 'Client queries']);
  assert.deepEqual(row(later), ['J4410', 'Queries about J4410 flare header']);
  assert.deepEqual(row(meeting), [null, 'Meeting 123-456-789']);
  assert.deepEqual(row(none), [null, 'Where to eat']);
  // again: nothing changes, even forced
  assert.equal(hub.messaging.migrateProjects(true), 0);
  assert.deepEqual(row(front), ['P-12513', 'Weekly review, Thursdays']);
  // a number someone cleared afterwards is not put back by a restart
  await priya.request('conv.update', { convId: named, project: null });
  assert.equal(hub.messaging.migrateProjects(), 0);
  assert.deepEqual(row(named), [null, 'Client queries']);

  assert.deepEqual(projectFromText('Webinar', 'Webinar 123-456-789: P-12 kick-off'), { project: null, topic: 'Webinar 123-456-789: P-12 kick-off' });
});
