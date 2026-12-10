// Who holds a Space's powers, and when they stop: an owner who is removed or made a guest hands the
// Space on; having made a Space is not ownership once you are out of it; a refused settings change
// changes nothing; and deleting a Space is not a way to read it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Message } from '@dex/core';
import type { HubClient } from '@dex/core/client';
import { office, until, me, send, cleanups } from './office.ts';

after(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

type Office = Awaited<ReturnType<typeof office>>;

async function staff(o: Office, username: string): Promise<HubClient> {
  const { c, identity } = await o.join(username);
  await o.owner.request('admin.decide', { deviceId: identity.deviceId, approve: true });
  await until(c, (s) => s.kind === 'ready');
  return c;
}

const notices = async (c: HubClient, convId: string) =>
  ((await c.request('msg.list', { convId })).messages as Message[]).filter((m) => m.system).map((m) => `${m.system!.kind}:${m.system!.users.join(',')}`);

test('an owner removed by an administrator hands the Space on, and has no say in it afterwards', async () => {
  const o = await office();
  const { owner, priya, ravi } = o;
  const meera = await staff(o, 'meera');
  // Priya owns it; Ravi joined before Meera, and Meera is its admin: the admin inherits
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', private: true, members: [me(ravi), me(meera), me(owner)] });
  await priya.request('conv.settings', { convId: sp.id, moderators: [me(meera)] });

  await owner.request('conv.removeMember', { convId: sp.id, userId: me(priya) });

  const now = (await meera.request('conv.list')).find((c) => c.id === sp.id)!;
  assert.equal(now.createdBy, me(meera), 'the longest-standing admin is the owner now');
  assert.deepEqual(now.moderators, [], 'and is not listed as an admin as well');
  assert.ok(!now.members.includes(me(priya)));
  assert.ok((await notices(meera, sp.id)).includes(`owner:${me(meera)}`), 'the Space is told who owns it now');
  // the person who made it is out: nothing of the owner's is left to her
  await assert.rejects(priya.request('conv.delete', { convId: sp.id }), /not found/);
  await assert.rejects(priya.request('conv.archive', { convId: sp.id, archived: true }), /not found/);

  // deleted by its new owner: the one who made it was not in it then, so she neither sees nor restores it
  await meera.request('conv.delete', { convId: sp.id });
  assert.deepEqual(await priya.request('conv.deleted.list'), []);
  await assert.rejects(priya.request('conv.restore', { convId: sp.id }), /not found/);
  await assert.rejects(priya.request('conv.deleted.messages', { convId: sp.id }), /not found/);
});

test('someone from the office who is made a guest stops owning and running Spaces', async () => {
  const o = await office();
  const { hub, owner, priya, ravi } = o;
  const mine = await priya.request('conv.create', { kind: 'space', name: 'Priya owns', private: true, members: [me(ravi)] });
  const theirs = await ravi.request('conv.create', { kind: 'space', name: 'Priya admins', private: true, members: [me(priya)] });
  await ravi.request('conv.settings', { convId: theirs.id, moderators: [me(priya)] });

  await owner.request('admin.setRole', { userId: me(priya), role: 'guest' });

  const a = (await ravi.request('conv.list')).find((c) => c.id === mine.id)!;
  assert.equal(a.createdBy, me(ravi), 'the Space she owned passed to a colleague in it');
  const b = (await ravi.request('conv.list')).find((c) => c.id === theirs.id)!;
  assert.deepEqual(b.moderators, [], 'and she is no admin anywhere');
  for (const convId of [mine.id, theirs.id]) {
    await assert.rejects(priya.request('conv.update', { convId, name: 'Renamed by a guest' }), /Only the person who created/);
    await assert.rejects(priya.request('conv.removeMember', { convId, userId: me(ravi) }), /moderators/);
    await assert.rejects(priya.request('conv.archive', { convId, archived: true }), /Only the owner/);
    await assert.rejects(priya.request('conv.delete', { convId }), /Only the owner/);
  }

  // the role is checked as well as the flags: a stale owner or admin mark gives a guest nothing
  hub.store.db.prepare('UPDATE conversations SET created_by = ? WHERE id = ?').run(me(priya), mine.id);
  hub.store.db.prepare('UPDATE conv_members SET moderator = 1 WHERE conv_id = ? AND user_id = ?').run(theirs.id, me(priya));
  await assert.rejects(priya.request('conv.update', { convId: mine.id, name: 'Renamed by a guest' }), /Only the person who created/);
  await assert.rejects(priya.request('conv.delete', { convId: mine.id }), /Only the owner/);
  await assert.rejects(priya.request('conv.settings', { convId: theirs.id, postPolicy: 'moderators' }), /Only the person who created/);
});

test('Space settings: a refused list of admins changes nothing else', async () => {
  const o = await office();
  const { priya, ravi } = o;
  const meera = await staff(o, 'meera'); // not in the Space
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', private: true, members: [me(ravi)] });
  await assert.rejects(priya.request('conv.settings', { convId: sp.id, postPolicy: 'moderators', addPolicy: 'moderators', moderators: [me(meera)] }), /Only people in this Space/);
  const after = (await priya.request('conv.list')).find((c) => c.id === sp.id)!;
  assert.equal(after.postPolicy, 'everyone');
  assert.equal(after.addPolicy, 'everyone');
  assert.deepEqual(after.moderators, []);
  // and a good one is applied whole
  const ok = await priya.request('conv.settings', { convId: sp.id, postPolicy: 'moderators', addPolicy: 'moderators', moderators: [me(ravi)] });
  assert.equal(ok.postPolicy, 'moderators');
  assert.equal(ok.addPolicy, 'moderators');
  assert.deepEqual(ok.moderators, [me(ravi)]);
});

test('deleting a Space is not a way to read it: an administrator deletes only from inside, and opens a deleted Space only if they were in it', async () => {
  const o = await office();
  const { owner, priya, ravi } = o;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Salaries', private: true, members: [me(ravi)] });
  await send(priya, sp.id, 'Not for the administrators');

  // an administrator who is not in it cannot delete it
  await assert.rejects(owner.request('conv.delete', { convId: sp.id }), /not found/);
  assert.ok((await priya.request('conv.list')).some((c) => c.id === sp.id), 'it is still there');

  await priya.request('conv.delete', { convId: sp.id });

  // the administrator sees that it was deleted and may restore it, but its messages and files stay closed
  const seen = await owner.request('conv.deleted.list');
  assert.deepEqual(seen.map((g) => g.id), [sp.id]);
  assert.equal(seen[0].canRestore, true);
  assert.equal(seen[0].canOpen, false);
  await assert.rejects(owner.request('conv.deleted.messages', { convId: sp.id }), /You were not in this group/);
  await assert.rejects(owner.request('conv.deleted.files', { convId: sp.id }), /You were not in this group/);
  // the people who were in it open it
  assert.equal((await ravi.request('conv.deleted.list'))[0].canOpen, true);
  assert.ok(((await ravi.request('conv.deleted.messages', { convId: sp.id })).messages as Message[]).some((m) => m.body === 'Not for the administrators'));

  // restoring gives it back to its people, with no look inside for the administrator
  const back = await owner.request('conv.restore', { convId: sp.id });
  assert.equal(back.lastMessage, null);
  assert.equal(back.joined, false);
  await assert.rejects(owner.request('msg.list', { convId: sp.id }), /not found/);
  assert.ok((await ravi.request('conv.list')).some((c) => c.id === sp.id));

  // an administrator who is in a Space deletes it, and then reads it as someone who was in it
  await priya.request('conv.addMembers', { convId: sp.id, userIds: [me(owner)] });
  await owner.request('conv.delete', { convId: sp.id });
  assert.equal((await owner.request('conv.deleted.list'))[0].canOpen, true);
  assert.ok(((await owner.request('conv.deleted.messages', { convId: sp.id })).messages as Message[]).some((m) => m.body === 'Not for the administrators'));
});

test('a Space restored after its owner or an admin was made a guest comes back without their powers, also when they are made a member again', async () => {
  const o = await office();
  const { hub, owner, priya, ravi } = o;
  const mine = await priya.request('conv.create', { kind: 'space', name: 'Priya owned', private: true, members: [me(ravi)] });
  const theirs = await ravi.request('conv.create', { kind: 'space', name: 'Priya ran', private: true, members: [me(priya)] });
  await ravi.request('conv.settings', { convId: theirs.id, moderators: [me(priya)] });
  await priya.request('conv.delete', { convId: mine.id });
  await ravi.request('conv.delete', { convId: theirs.id });
  // made a guest while both are deleted: the demotion finds no live Space of hers to take her powers from
  await owner.request('admin.setRole', { userId: me(priya), role: 'guest' });
  await owner.request('conv.restore', { convId: mine.id });
  await ravi.request('conv.restore', { convId: theirs.id });

  const maker = (id: string) => (hub.store.db.prepare('SELECT created_by FROM conversations WHERE id = ?').get(id) as { created_by: string }).created_by;
  const admin = (id: string) => (hub.store.db.prepare('SELECT moderator FROM conv_members WHERE conv_id = ? AND user_id = ?').get(id, me(priya)) as { moderator: number } | undefined)?.moderator;
  assert.equal(maker(mine.id), me(ravi), 'the Space she owned passed to a colleague in it, as when an owner becomes a guest');
  assert.equal(admin(theirs.id), 0, 'she is back in the Space she ran, as a guest in it and no admin');
  const list = await ravi.request('conv.list');
  assert.equal(list.find((c) => c.id === mine.id)!.createdBy, me(ravi));
  assert.deepEqual(list.find((c) => c.id === theirs.id)!.moderators, []);
  assert.ok((await notices(ravi, mine.id)).some((n) => n.startsWith('owner:')), 'and the Space is told who owns it now');

  // a member again: what she held before does not come back by itself
  await owner.request('admin.setRole', { userId: me(priya), role: 'member' });
  await assert.rejects(priya.request('conv.delete', { convId: mine.id }), /Only the owner/);
  await assert.rejects(priya.request('conv.archive', { convId: mine.id, archived: true }), /Only the owner/);
  await assert.rejects(priya.request('conv.settings', { convId: theirs.id, postPolicy: 'moderators' }));
});
