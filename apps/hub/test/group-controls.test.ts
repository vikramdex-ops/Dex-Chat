// Group controls on par with Cliq, Teams and Slack (docs/GROUPS.md): each person's alert level and keywords,
// who may @everyone and pin, the links bar, templates and copies, project numbers, closed groups found by name
// and asked to join, the Control room's group list, quiet-group suggestions, and the hub's migration.
// Every rule is tried both ways (allowed and refused), and with a guest.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createIdentity } from '@dex/core';
import type { Message } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { alertWanted, keywordHit, linkKind, missedAlerts } from '@dex/core/groups';
import { Hub } from '../src/hub.ts';
import { office, until, me, send, cleanups, nextEvent } from './office.ts';

after(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

type Office = Awaited<ReturnType<typeof office>>;

async function staff(o: Office, username: string): Promise<HubClient> {
  const { c, identity } = await o.join(username);
  await o.owner.request('admin.decide', { deviceId: identity.deviceId, approve: true });
  await until(c, (s) => s.kind === 'ready');
  return c;
}

/** A guest invited by Priya into a Space, signed in. */
async function guestIn(o: Office, convId: string, username = 'ana'): Promise<HubClient> {
  await o.owner.request('admin.policy.set', { spaceGuestInvites: true });
  const inv = await o.priya.request('guests.inviteToSpace', { convId, name: 'Ana Client', company: 'ClientCo', days: 30, email: 'ana@clientco.example', kind: 'client' });
  const g = new HubClient({ identity: createIdentity(), account: { username, domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ANA-LAPTOP' } });
  cleanups.push(() => g.disconnect());
  g.setInvite(inv.code);
  g.connect({ host: '127.0.0.1', port: o.hub.port, fp: o.hub.fingerprint });
  await until(g, (s) => s.kind === 'ready');
  return g;
}

const notices = async (c: HubClient, convId: string) =>
  ((await c.request('msg.list', { convId })).messages as Message[]).filter((m) => m.system).map((m) => `${m.system!.kind}:${m.system!.users.join(',')}${m.system!.why ? `:${m.system!.why}` : ''}`);

test('shared rules: alert levels, keywords and what a link may be', () => {
  const hit = { mentioned: false, reply: false, keyword: false };
  assert.equal(alertWanted(undefined, hit), true, 'an older hub sends no level: everything');
  assert.equal(alertWanted('all', hit), true);
  assert.equal(alertWanted('mentions', hit), false);
  assert.equal(alertWanted('mentions', { ...hit, mentioned: true }), true);
  assert.equal(alertWanted('mentions', { ...hit, reply: true }), true);
  assert.equal(alertWanted('mentions', { ...hit, keyword: true }), true);
  assert.equal(alertWanted('none', { mentioned: true, reply: true, keyword: true }), false);
  assert.equal(keywordHit('see P-12513 rev B', ['p-12513']), true);
  assert.equal(keywordHit('see P-125130', ['P-12513']), false, 'not inside a longer number');
  assert.equal(keywordHit('stress check due', ['Stress']), true);
  assert.equal(keywordHit('distressed', ['stress']), false);
  assert.equal(keywordHit('<@01ARZ3NDEKTSV4RRFFQ69G5FAV> hi', ['01ARZ3NDEKTSV4RRFFQ69G5FAV']), false, 'mention tokens are not words');
  assert.equal(linkKind('https://one.example/projects/P-00000'), 'web');
  assert.equal(linkKind('\\\\nas01\\Projects\\P-00000\\Register.xlsx'), 'share');
  assert.equal(linkKind('Q:\\Projects\\P-00000'), 'share');
  assert.equal(linkKind('dexconnect://conversation/abc'), 'app');
  assert.equal(linkKind('javascript:alert(1)'), null);
  assert.equal(linkKind('ftp://x'), null);
  assert.equal(missedAlerts({ mentioned: false, personal: false, kind: 'space' }), true, 'older hub items alert as before');
  assert.equal(missedAlerts({ notify: 'mentions', mentioned: false, personal: true, kind: 'space' }), true, 'a reply from an older hub counts as personal');
  assert.equal(missedAlerts({ notify: 'mentions', mentioned: false, personal: false, keyword: true, kind: 'space' }), true);
  assert.equal(missedAlerts({ notify: 'none', mentioned: true, personal: true, kind: 'space' }), false);
});

test('notify level and keywords: each person’s own; the unread count still counts everything; missed items carry them', async () => {
  const o = await office();
  const { priya, ravi } = o;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Noisy group', members: [me(ravi)] });
  assert.equal(sp.notify, 'all');
  await assert.rejects(ravi.request('conv.notify', { convId: sp.id, level: 'some' as never }), /Everything, Mentions/);
  const quiet = await ravi.request('conv.notify', { convId: sp.id, level: 'mentions' });
  assert.equal(quiet.notify, 'mentions');
  // Priya's level is her own
  assert.equal((await priya.request('conv.list')).find((c) => c.id === sp.id)!.notify, 'all');
  // not in it: refused
  const meera = await staff(o, 'meera');
  await assert.rejects(meera.request('conv.notify', { convId: sp.id, level: 'none' }), /not found/);

  // keywords: cleaned, no duplicates
  const kw = await ravi.request('notify.keywords.set', { words: [' P-00000 ', 'p-00000', 'x', 'stress', 42 as never] });
  assert.deepEqual(kw.words, ['P-00000', 'stress']);
  assert.deepEqual((await ravi.request('notify.keywords.get')).words, ['P-00000', 'stress']);

  const cursor = (await ravi.request('notify.missed', {})).cursor;
  await send(priya, sp.id, 'plain line');
  await send(priya, sp.id, 'P-00000 isometrics are in');
  const list = (await ravi.request('conv.list')).find((c) => c.id === sp.id)!;
  assert.equal(list.unread, 2, 'the unread count counts everything');
  const missed = (await ravi.request('notify.missed', { after: cursor })).items;
  assert.deepEqual(missed.map((i) => [i.notify, !!i.keyword]), [['mentions', false], ['mentions', true]]);
  assert.deepEqual(missed.map((i) => missedAlerts(i)), [false, true]);
});

test('who may @everyone: the hub refuses it from members of a group that keeps it to its owner and admins', async () => {
  const o = await office();
  const { priya, ravi } = o;
  const meera = await staff(o, 'meera');
  // a plain group, as before: anyone; a new project group: the owner and admins
  const plain = await priya.request('conv.create', { kind: 'space', name: 'Lunch', members: [me(ravi), me(meera)] });
  assert.equal(plain.mentionPolicy, 'everyone');
  await send(ravi, plain.id, '<@all> cake in the pantry');
  const proj = await priya.request('conv.create', { kind: 'space', name: 'Piping P-00000', project: 'P-00000', members: [me(ravi), me(meera)] });
  assert.equal(proj.mentionPolicy, 'moderators');
  await assert.rejects(send(ravi, proj.id, '<@all> please read'), /Only the owner and admins can @everyone/);
  await send(ravi, proj.id, 'plain message is fine');
  await send(priya, proj.id, '<@all> kick-off at 10');
  // an edit cannot add it either
  const mine = await send(ravi, proj.id, 'draft');
  await assert.rejects(ravi.request('msg.edit', { messageId: mine.id, body: 'draft <@all>' }), /@everyone/);
  // a forward of a message with @everyone is refused the same way
  const cake = (await ravi.request('msg.list', { convId: plain.id })).messages.find((m) => m.body.includes('cake'))!;
  await assert.rejects(ravi.request('msg.forward', { messageId: cake.id, convIds: [proj.id] }), /@everyone/);
  // an admin may; a member may not change the rule; the owner opens it to everyone
  await priya.request('conv.settings', { convId: proj.id, moderators: [me(meera)] });
  await send(meera, proj.id, '<@all> from an admin');
  await assert.rejects(ravi.request('conv.settings', { convId: proj.id, mentionPolicy: 'everyone' }), /moderator|administrator/);
  await assert.rejects(priya.request('conv.settings', { convId: proj.id, mentionPolicy: 'all' as never }), /mentionPolicy must be/);
  assert.equal((await priya.request('conv.settings', { convId: proj.id, mentionPolicy: 'everyone' })).mentionPolicy, 'everyone');
  await send(ravi, proj.id, '<@all> now anyone can');

  // a guest in a group that keeps it to the owner and admins is refused too
  await priya.request('conv.settings', { convId: proj.id, mentionPolicy: 'moderators' });
  const g = await guestIn(o, proj.id);
  await assert.rejects(send(g, proj.id, '<@all> hello from the client'), /@everyone/);
  await send(g, proj.id, 'hello from the client');
});

test('who may pin: any member, or the owner and admins (pinning and unpinning)', async () => {
  const o = await office();
  const { priya, ravi } = o;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pins', members: [me(ravi)] });
  assert.equal(sp.pinPolicy, 'everyone');
  const m = await send(ravi, sp.id, 'pin me');
  assert.equal((await ravi.request('msg.pin', { messageId: m.id, pinned: true })).pinned, true);
  await assert.rejects(ravi.request('conv.settings', { convId: sp.id, pinPolicy: 'moderators' }), /moderator|administrator/);
  assert.equal((await priya.request('conv.settings', { convId: sp.id, pinPolicy: 'moderators' })).pinPolicy, 'moderators');
  await assert.rejects(ravi.request('msg.pin', { messageId: m.id, pinned: false }), /Only the owner and admins pin/);
  const other = await send(ravi, sp.id, 'another');
  await assert.rejects(ravi.request('msg.pin', { messageId: other.id, pinned: true }), /Only the owner and admins pin/);
  assert.equal((await priya.request('msg.pin', { messageId: other.id, pinned: true })).pinned, true);
  assert.equal((await priya.request('msg.pin', { messageId: m.id, pinned: false })).pinned, false);
  // a guest is not an admin
  const g = await guestIn(o, sp.id);
  await assert.rejects(g.request('msg.pin', { messageId: other.id, pinned: false }), /Only the owner and admins pin/);
  // a Direct conversation is not touched by any of this
  const dm = await ravi.request('conv.create', { kind: 'direct', members: [me(priya)] });
  const dmMsg = await send(ravi, dm.id, 'direct pin');
  assert.equal((await ravi.request('msg.pin', { messageId: dmMsg.id, pinned: true })).pinned, true);
});

test('the links bar: owner and admins (or everyone), up to ten, guests see only links marked for them, removal hides', async () => {
  const o = await office();
  const { priya, ravi } = o;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Links', members: [me(ravi)] });
  assert.deepEqual(sp.links, []);
  assert.equal(sp.linkPolicy, 'moderators');
  await assert.rejects(ravi.request('group.links.add', { convId: sp.id, title: 'Folder', url: '\\\\nas01\\Projects' }), /Only the owner and admins change the links/);
  await assert.rejects(priya.request('group.links.add', { convId: sp.id, title: 'Bad', url: 'javascript:alert(1)' }), /web address/);
  await assert.rejects(priya.request('group.links.add', { convId: sp.id, title: '  ', url: 'https://x.example' }), /name/);
  const v1 = await priya.request('group.links.add', { convId: sp.id, title: 'Project folder', url: '\\\\nas01\\Projects\\P-00000' });
  const v2 = await priya.request('group.links.add', { convId: sp.id, title: 'Client portal', url: 'https://portal.example/p', guests: true });
  assert.deepEqual(v2.links!.map((l) => [l.title, l.kind, l.guests]), [['Project folder', 'share', false], ['Client portal', 'web', true]]);
  assert.equal(v1.links!.length, 1);
  // Ravi sees both (pushed with the conversation)
  assert.equal((await ravi.request('conv.list')).find((c) => c.id === sp.id)!.links!.length, 2);
  // everyone may add, once the owner says so
  await priya.request('conv.settings', { convId: sp.id, linkPolicy: 'everyone' });
  const v3 = await ravi.request('group.links.add', { convId: sp.id, title: 'Register', url: 'https://one.example/register' });
  // a guest sees only the link marked for guests, and may not add one even when everyone may
  const g = await guestIn(o, sp.id);
  assert.deepEqual((await g.request('conv.list')).find((c) => c.id === sp.id)!.links!.map((l) => l.title), ['Client portal']);
  await assert.rejects(g.request('group.links.add', { convId: sp.id, title: 'Mine', url: 'https://g.example' }), /Only people from the office/);
  // removed: hidden, the row is kept
  const reg = v3.links!.find((l) => l.title === 'Register')!;
  const after = await priya.request('group.links.remove', { convId: sp.id, linkId: reg.id });
  assert.ok(!after.links!.some((l) => l.id === reg.id));
  const row = o.hub.store.db.prepare('SELECT removed_at, removed_by FROM conv_links WHERE id = ?').get(reg.id) as { removed_at: number; removed_by: string };
  assert.ok(row.removed_at > 0 && row.removed_by === me(priya), 'kept, marked removed');
  // changed: marked for guests
  const folder = after.links!.find((l) => l.title === 'Project folder')!;
  await priya.request('group.links.update', { convId: sp.id, linkId: folder.id, guests: true, title: 'Shared folder' });
  assert.deepEqual((await g.request('conv.list')).find((c) => c.id === sp.id)!.links!.map((l) => l.title).sort(), ['Client portal', 'Shared folder']);
  // ten at most
  for (let i = 0; i < 8; i++) await priya.request('group.links.add', { convId: sp.id, title: `L${i}`, url: `https://x.example/${i}` });
  await assert.rejects(priya.request('group.links.add', { convId: sp.id, title: 'Eleven', url: 'https://x.example/11' }), /up to 10 links/);
});

test('templates and copies: rules, links and pinned notes; never messages or guests; people only when asked', async () => {
  const o = await office();
  const { priya, ravi, owner } = o;
  const meera = await staff(o, 'meera');
  const list = await ravi.request('group.templates.list');
  assert.deepEqual(list.filter((t) => t.builtIn).map((t) => t.id), ['builtin:project', 'builtin:discipline', 'builtin:client', 'builtin:announcements']);

  // from the Announcements template: its rules and a pinned note
  const ann = await priya.request('group.create', { template: 'builtin:announcements', name: 'Office news', members: [me(ravi)] });
  assert.deepEqual([ann.postPolicy, ann.addPolicy, ann.mentionPolicy, ann.pinPolicy, ann.private], ['moderators', 'moderators', 'moderators', 'moderators', false]);
  const pins = await priya.request('msg.pins', { convId: ann.id });
  assert.equal(pins.length, 1);
  assert.match(pins[0].body, /Announcements only/);
  await assert.rejects(priya.request('group.create', { template: 'builtin:nothing', name: 'X' }), /template is no longer there/);
  // the client template is closed, and a project number is taken
  const cli = await priya.request('group.create', { template: 'builtin:client', name: 'Client P-00000', project: 'P-00000' });
  assert.equal(cli.private, true);
  assert.equal(cli.project, 'P-00000');

  // a source group with a link, a pin, a message, a guest and a member
  const src = await priya.request('conv.create', { kind: 'space', name: 'Piping P-00001', project: 'P-00001', members: [me(ravi), me(meera)] });
  await priya.request('conv.settings', { convId: src.id, pinPolicy: 'moderators', linkPolicy: 'everyone' });
  await priya.request('group.links.add', { convId: src.id, title: 'Model', url: 'https://one.example/model' });
  const note = await send(priya, src.id, `Checklist for <@${me(ravi)}>: rev B`);
  await priya.request('msg.pin', { messageId: note.id, pinned: true });
  await send(ravi, src.id, 'a message that must never be copied');
  await guestIn(o, src.id);

  // saving and copying is for the owner and admins
  await assert.rejects(ravi.request('group.templates.save', { convId: src.id, name: 'Mine' }), /owner and admins/);
  await assert.rejects(ravi.request('group.duplicate', { convId: src.id, name: 'Copy' }), /owner and admins/);
  const t = await priya.request('group.templates.save', { convId: src.id, name: 'Piping project', description: 'Our usual' });
  assert.equal(t.builtIn, false);
  assert.deepEqual([t.pinPolicy, t.linkPolicy, t.mentionPolicy, t.project], ['moderators', 'everyone', 'moderators', true]);
  assert.deepEqual(t.links.map((l) => l.title), ['Model']);
  assert.deepEqual(t.starter, ['Checklist for @Ravi: rev B'], 'names written out: nobody is pinged again');
  await assert.rejects(priya.request('group.templates.save', { convId: src.id, name: 'piping PROJECT' }), /already exists/);
  await assert.rejects(priya.request('group.templates.save', { convId: src.id, name: 'Project group' }), /already exists/);
  // everyone from the office sees it; a guest sees no templates
  assert.ok((await meera.request('group.templates.list')).some((x) => x.id === t.id && !x.canRemove));
  assert.ok((await owner.request('group.templates.list')).some((x) => x.id === t.id && x.canRemove));

  // a group from the saved template
  const fromT = await meera.request('group.create', { template: t.id, name: 'Piping P-00002', project: 'P-00002' });
  assert.deepEqual(fromT.links!.map((l) => l.title), ['Model']);
  assert.equal((await meera.request('msg.pins', { convId: fromT.id }))[0].body, 'Checklist for @Ravi: rev B');

  // the copy: rules, links, pins; nobody else unless asked; never guests; never messages
  const copy = await priya.request('group.duplicate', { convId: src.id, name: 'Piping P-00003', project: 'P-00003' });
  assert.deepEqual(copy.members, [me(priya)]);
  assert.deepEqual([copy.pinPolicy, copy.linkPolicy, copy.project], ['moderators', 'everyone', 'P-00003']);
  assert.deepEqual(copy.links!.map((l) => l.title), ['Model']);
  const copied = (await priya.request('msg.list', { convId: copy.id })).messages.filter((m) => !m.system);
  assert.deepEqual(copied.map((m) => m.body), ['Checklist for @Ravi: rev B']);
  const withPeople = await priya.request('group.duplicate', { convId: src.id, name: 'Piping P-00004', withMembers: true });
  const roles = new Map((await priya.request('directory.list')).users.map((u) => [u.id, u.role] as const));
  assert.deepEqual(withPeople.members.map((id) => roles.get(id)).filter((r) => r === 'guest'), [], 'no guest comes along');
  assert.deepEqual(new Set(withPeople.members), new Set([me(priya), me(ravi), me(meera)]));

  // removing: whoever saved it, or an administrator; the built-in ones stay
  await assert.rejects(meera.request('group.templates.remove', { id: t.id }), /Only whoever saved/);
  await assert.rejects(owner.request('group.templates.remove', { id: 'builtin:project' }), /comes with stay/);
  await owner.request('group.templates.remove', { id: t.id });
  assert.ok(!(await priya.request('group.templates.list')).some((x) => x.id === t.id));
  assert.ok(o.hub.store.db.prepare('SELECT 1 FROM group_templates WHERE id = ? AND removed_at IS NOT NULL').get(t.id), 'hidden, not erased');
});

test('a guest gets no templates, no copies, no project list and no closed groups', async () => {
  const o = await office();
  const { priya } = o;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'With a guest P-00009', project: 'P-00009' });
  const g = await guestIn(o, sp.id);
  assert.deepEqual(await g.request('group.templates.list'), []);
  assert.deepEqual(await g.request('group.forProject', { project: 'P-00009' }), { groups: [], people: [] });
  assert.deepEqual(await g.request('group.findable'), []);
  assert.deepEqual(await g.request('group.desk'), { requests: [], suggestions: [] });
  await assert.rejects(g.request('group.duplicate', { convId: sp.id, name: 'Mine' }), /Only people from the office/);
  await assert.rejects(g.request('group.create', { template: 'builtin:project', name: 'Mine' }), /Only people from the office/);
  await assert.rejects(g.request('group.join.ask', { convId: sp.id }), /Only people from the office/);
  await assert.rejects(g.request('admin.groups.list'), /administrators/);
});

test('a project number: groups with it the person may know of, and their office people', async () => {
  const o = await office();
  const { priya, ravi } = o;
  const meera = await staff(o, 'meera');
  const arun = await staff(o, 'arun');
  const open = await priya.request('conv.create', { kind: 'space', name: 'Piping P-00010', project: 'P-00010', members: [me(ravi)] });
  const closed = await meera.request('conv.create', { kind: 'space', name: 'Stress P-00010', project: 'P-00010', private: true, members: [me(arun)] });
  await priya.request('conv.create', { kind: 'space', name: 'Other P-00011', project: 'P-00011', members: [me(meera)] });
  const r = await ravi.request('group.forProject', { project: 'p-00010' });
  assert.deepEqual(r.groups.map((x) => x.name), ['Piping P-00010'], 'a closed group not found by name stays hidden');
  assert.deepEqual(r.people, [me(priya)]);
  await meera.request('conv.settings', { convId: closed.id, findable: true });
  const r2 = await ravi.request('group.forProject', { project: 'P-00010' });
  assert.deepEqual(r2.groups.map((x) => [x.name, x.joined, x.private]), [['Piping P-00010', true, false], ['Stress P-00010', false, true]]);
  assert.deepEqual(r2.people, [me(priya)], 'the people of a closed group are named only to its members');
  const r3 = await arun.request('group.forProject', { project: 'P-00010' });
  assert.deepEqual(new Set(r3.people), new Set([me(priya), me(ravi), me(meera)]));
  assert.deepEqual(await ravi.request('group.forProject', { project: 'nonsense' }), { groups: [], people: [] });
  assert.ok(open.id);
});

test('join requests: a closed group found by name; owner and admins answer from the Desk; the answer is a notice', async () => {
  const o = await office();
  const { priya, ravi, owner } = o;
  const meera = await staff(o, 'meera');
  const arun = await staff(o, 'arun');
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Bid team', private: true, members: [me(meera)] });
  assert.equal(sp.findable, false);
  // hidden as today until the owner says otherwise
  assert.deepEqual(await ravi.request('group.findable'), []);
  await assert.rejects(ravi.request('group.join.ask', { convId: sp.id }), /Group not found/);
  await assert.rejects(ravi.request('conv.join', { convId: sp.id }), /not found/);
  // an admin is not the owner: refused
  await priya.request('conv.settings', { convId: sp.id, moderators: [me(meera)] });
  await assert.rejects(meera.request('conv.settings', { convId: sp.id, findable: true }), /only the owner/);
  assert.equal((await priya.request('conv.settings', { convId: sp.id, findable: true })).findable, true);
  // found by name: no contents, only the name, owner and how many
  const found = await ravi.request('group.findable');
  assert.deepEqual(found.map((f) => [f.name, f.ownerId, f.members, f.asked]), [['Bid team', me(priya), 2, false]]);
  assert.equal(Object.keys(found[0]).includes('topic'), false);
  await assert.rejects(ravi.request('msg.list', { convId: sp.id }), /not found/);

  // asking: once
  const deskEvent = nextEvent(meera, 'group.desk.changed');
  await ravi.request('group.join.ask', { convId: sp.id, note: 'I am on the bid now' });
  await deskEvent;
  await assert.rejects(ravi.request('group.join.ask', { convId: sp.id }), /asked already/);
  assert.equal((await ravi.request('group.findable'))[0].asked, true);
  // the owner and the admin see it; a plain member, or an office administrator outside the group, do not
  const forPriya = await priya.request('group.desk');
  assert.deepEqual(forPriya.requests.map((r) => [r.userId, r.note, r.convName]), [[me(ravi), 'I am on the bid now', 'Bid team']]);
  assert.equal((await meera.request('group.desk')).requests.length, 1);
  assert.equal((await owner.request('group.desk')).requests.length, 0);
  await priya.request('conv.settings', { convId: sp.id, moderators: [] });
  assert.equal((await meera.request('group.desk')).requests.length, 0);
  await assert.rejects(meera.request('group.join.decide', { requestId: forPriya.requests[0].id, approve: true }), /Only the owner and admins/);

  // approved: added, with a notice, and told
  const told = nextEvent<{ approved: boolean }>(ravi, 'group.join.answered');
  await priya.request('group.join.decide', { requestId: forPriya.requests[0].id, approve: true });
  assert.equal((await told).approved, true);
  assert.ok((await ravi.request('conv.list')).some((c) => c.id === sp.id));
  assert.ok((await notices(priya, sp.id)).includes(`added:${me(ravi)}:joinApproved`));
  await assert.rejects(priya.request('group.join.decide', { requestId: forPriya.requests[0].id, approve: true }), /answered already/);

  // declined: a notice, not added
  await arun.request('group.join.ask', { convId: sp.id });
  const req = (await priya.request('group.desk')).requests[0];
  await priya.request('group.join.decide', { requestId: req.id, approve: false });
  assert.ok(!(await arun.request('conv.list')).some((c) => c.id === sp.id));
  assert.ok((await notices(priya, sp.id)).includes(`declined:${me(arun)}`));
  // asking again after a decline, then taking it back
  await arun.request('group.join.ask', { convId: sp.id });
  await arun.request('group.join.withdraw', { convId: sp.id });
  assert.equal((await priya.request('group.desk')).requests.length, 0);
});

test('Control room ▸ Groups: administrators only; facts, never messages; archive and nudge the owner', async () => {
  const o = await office();
  const { priya, ravi, owner } = o;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Secret P-00020', project: 'P-00020', private: true, members: [me(ravi)] });
  await send(priya, sp.id, 'something only the group reads');
  await assert.rejects(ravi.request('admin.groups.list'), /administrators/);
  const rows = await owner.request('admin.groups.list');
  const row = rows.find((r) => r.id === sp.id)!;
  assert.deepEqual([row.name, row.project, row.ownerId, row.members, row.guests, row.archived, row.joined, row.ownerGone], ['Secret P-00020', 'P-00020', me(priya), 2, 0, false, false, false]);
  assert.ok(row.lastActivity! > 0);
  assert.ok(!JSON.stringify(rows).includes('something only the group reads'));
  // the administrator still cannot read it
  await assert.rejects(owner.request('msg.list', { convId: sp.id }), /not found/);
  // archive from the Control room: a notice in the group
  const archived = await owner.request('admin.groups.archive', { convId: sp.id, archived: true });
  assert.equal(archived.archived, true);
  assert.ok((await notices(priya, sp.id)).includes('archived:'));
  await owner.request('admin.groups.archive', { convId: sp.id, archived: false });
  // nudge: a Desk item for the owner, once until answered
  await owner.request('admin.groups.nudge', { convId: sp.id, note: 'Is this still needed?' });
  await assert.rejects(owner.request('admin.groups.nudge', { convId: sp.id }), /asked already/);
  const desk = await priya.request('group.desk');
  assert.deepEqual(desk.suggestions.map((s) => [s.kind, s.by, s.note]), [['nudge', me(owner), 'Is this still needed?']]);
  await priya.request('group.suggestion.answer', { id: desk.suggestions[0].id, archive: false });
  assert.deepEqual((await priya.request('group.desk')).suggestions, []);
  // no owner left at the office: shown, and a nudge is refused
  o.hub.store.db.prepare('UPDATE conversations SET created_by = ? WHERE id = ?').run('01ARZ3NDEKTSV4RRFFQ69G5FAV', sp.id);
  assert.equal((await owner.request('admin.groups.list')).find((r) => r.id === sp.id)!.ownerGone, true);
  await assert.rejects(owner.request('admin.groups.nudge', { convId: sp.id }), /no owner/);
});

test('quiet groups: off by default; on, the owner is asked once a quiet period; nothing is archived by itself', async () => {
  const o = await office();
  const { priya, ravi, owner } = o;
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Old job', members: [me(ravi)] });
  await send(priya, sp.id, 'last words');
  const old = Date.now() - 100 * 86400_000;
  o.hub.store.db.prepare('UPDATE messages SET created_at = ? WHERE conv_id = ?').run(old, sp.id);
  o.hub.store.db.prepare('UPDATE conversations SET created_at = ? WHERE id = ?').run(old, sp.id);
  assert.equal(o.hub.groups.quietTick(true), 0, 'off unless turned on');
  await assert.rejects(owner.request('admin.policy.set', { quietGroupDays: 5 }), /30 to 730/);
  await assert.rejects(ravi.request('admin.policy.set', { quietGroupArchive: true }), /administrators/);
  const p = await owner.request('admin.policy.set', { quietGroupArchive: true, quietGroupDays: 90 });
  assert.equal(p.quietGroupArchive, true);
  assert.equal(p.quietGroupDays, 90);
  assert.ok(o.hub.groups.quietTick(true) >= 1);
  const s = (await priya.request('group.desk')).suggestions.find((x) => x.convId === sp.id)!;
  assert.equal(s.kind, 'quiet');
  assert.equal(s.since, old);
  assert.equal((await ravi.request('group.desk')).suggestions.length, 0, 'only the owner is asked');
  assert.equal((await priya.request('conv.list')).find((c) => c.id === sp.id)!.archived, false, 'nothing archived by itself');
  // asked once; kept: not asked again for another quiet period
  o.hub.groups.quietTick(true);
  assert.equal((await priya.request('group.desk')).suggestions.filter((x) => x.convId === sp.id).length, 1);
  await assert.rejects(ravi.request('group.suggestion.answer', { id: s.id, archive: true }), /answered already/);
  await priya.request('group.suggestion.answer', { id: s.id, archive: false });
  o.hub.groups.quietTick(true);
  assert.equal((await priya.request('group.desk')).suggestions.filter((x) => x.convId === sp.id).length, 0);
  // a second quiet group, archived from the Desk item
  const sp2 = await priya.request('conv.create', { kind: 'space', name: 'Older job' });
  o.hub.store.db.prepare('UPDATE conversations SET created_at = ? WHERE id = ?').run(old, sp2.id);
  o.hub.groups.quietTick(true);
  const s2 = (await priya.request('group.desk')).suggestions.find((x) => x.convId === sp2.id)!;
  await priya.request('group.suggestion.answer', { id: s2.id, archive: true });
  assert.equal((await priya.request('conv.list')).find((c) => c.id === sp2.id)!.archived, true);
});

test('migration: a hub from before these columns opens; old groups keep anyone @everyone and pinning; links default to owner and admins', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexmig-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const identity = createIdentity();
  const account = { username: 'vikram', domain: 'DEX', displayName: 'Vikram', hostname: 'vikram-pc' };
  const start = async () => {
    const hub = new Hub({ dataDir: dir, port: 0, host: '127.0.0.1', discoveryPort: false, updates: false, holidaySeed: false });
    await hub.start();
    const c = new HubClient({ identity, account });
    c.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
    await until(c, (s) => s.kind === 'ready');
    return { hub, c };
  };
  const a = await start();
  const sp = await a.c.request('conv.create', { kind: 'space', name: 'From before P-00030', project: 'P-00030' });
  a.c.disconnect();
  await a.hub.stop();
  // as an older hub left it: none of the new columns or tables
  const db = new DatabaseSync(path.join(dir, 'hub.db'));
  for (const [t, col] of [['conversations', 'mention_policy'], ['conversations', 'pin_policy'], ['conversations', 'link_policy'], ['conversations', 'findable'], ['conv_members', 'notify']]) db.exec(`ALTER TABLE ${t} DROP COLUMN ${col}`);
  for (const t of ['conv_links', 'group_templates', 'join_requests', 'group_suggestions', 'notify_keywords']) db.exec(`DROP TABLE ${t}`);
  db.close();
  const b = await start();
  cleanups.push(async () => { b.c.disconnect(); await b.hub.stop(); });
  const v = (await b.c.request('conv.list')).find((c) => c.id === sp.id)!;
  assert.deepEqual([v.mentionPolicy, v.pinPolicy, v.linkPolicy, v.findable, v.notify], ['everyone', 'everyone', 'moderators', false, 'all']);
  assert.deepEqual(v.links, []);
  await send(b.c, sp.id, '<@all> still fine here');
  assert.deepEqual((await b.c.request('notify.keywords.get')).words, []);
});
