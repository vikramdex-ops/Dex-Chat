// What a guest (or a client: the same account, another badge) receives from the hub. Nothing about
// colleagues they share no conversation with, only a name, job title, department and presence of
// those they do, and no office data (src/guest-rules.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createIdentity } from '@dex/core';
import type { PublicUser, Message, WorkState } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { office, until, me, send, nextEvent, cleanups } from './office.ts';

type Office = Awaited<ReturnType<typeof office>>;
type Identity = ReturnType<typeof createIdentity>;
type Seen = Array<[string, unknown]>;
const PRIVATE = { email: 'person@office.example', phone: '9000000001', extension: '4711', location: 'Bay 7', employeeId: 'E-77', birthday: '04-12', joinedOn: '2020-01-06' };
const SECRETS = [...Object.values(PRIVATE), 'at the dentist', 'working on the bid'];

async function staff(o: Office, username: string): Promise<HubClient> {
  const { c, identity } = await o.join(username);
  await o.owner.request('admin.decide', { deviceId: identity.deviceId, approve: true });
  await until(c, (s) => s.kind === 'ready');
  return c;
}

function connect(o: Office, identity: Identity, code?: string): HubClient & { seen: Seen } {
  const g = new HubClient({ identity, account: { username: 'ana', domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ANA-LAPTOP' } }) as HubClient & { seen: Seen };
  cleanups.push(() => g.disconnect());
  g.seen = [];
  g.on('event', (n: string, d: unknown) => g.seen.push([n, d]));
  if (code) g.setInvite(code);
  g.connect({ host: '127.0.0.1', port: o.hub.port, fp: o.hub.fingerprint });
  return g;
}

/** An office, a Space of Priya's with a guest in it; Ravi and the owner share nothing with the guest. */
async function withGuest(kind: 'guest' | 'client' = 'guest') {
  const o = await office();
  const space = await o.priya.request('conv.create', { kind: 'space', name: 'Shared', private: true });
  const { code } = await o.priya.request('guests.inviteToSpace', { convId: space.id, name: 'Ana Client', days: 7, kind });
  const identity = createIdentity();
  const guest = connect(o, identity, code);
  await until(guest, (s) => s.kind === 'ready');
  return { ...o, o, space, guest, identity };
}

/** Everything sent before this has arrived at `c`. */
const settle = async (o: Office, ...cs: HubClient[]) => { for (const c of [o.owner, o.priya, o.ravi, ...cs]) await c.request('ping'); await new Promise((r) => setTimeout(r, 60)); for (const c of cs) await c.request('ping'); };
const ids = (users: PublicUser[]) => users.map((u) => u.id).sort();
const noSecrets = (what: string, data: unknown) => { const s = JSON.stringify(data); for (const x of SECRETS) assert.ok(!s.includes(x), `${what} carries "${x}"`); };

for (const kind of ['guest', 'client'] as const) test(`a ${kind} hears nothing about colleagues they share no conversation with`, async () => {
  const { o, owner, priya, ravi, guest, hub } = await withGuest(kind);
  const strangers = [me(ravi), me(owner)];
  guest.seen.length = 0;
  await owner.request('admin.org.setProfile', { userId: me(ravi), ...PRIVATE });
  await owner.request('admin.org.saveDepartment', { name: 'Stress' });
  await ravi.request('me.update', { statusText: 'at the dentist', availability: 'busy' });
  await ravi.request('me.update', { ooo: { until: Date.now() + 86400_000, message: 'at the dentist', delegateId: null } });
  await ravi.request('work.checkIn', { mode: 'home', note: 'working on the bid' });
  await priya.request('work.checkIn', { mode: 'office', note: 'working on the bid' });
  await ravi.request('me.idle', { idle: true });
  // a call between two strangers, and a lounge of theirs
  const dm = await ravi.request('conv.create', { kind: 'direct', members: [me(owner)] });
  await ravi.request('room.start', { convId: dm.id, video: false });
  const team = await ravi.request('conv.create', { kind: 'space', name: 'Internal', private: true, members: [me(owner)] });
  const lounge = await ravi.request('lounge.create', { convId: team.id, name: 'Tea' });
  await ravi.request('lounge.join', { id: lounge.id } as never).catch(() => {});
  // someone new, then Ravi's app closes and he is offboarded
  const meera = await staff(o, 'meera');
  strangers.push(me(meera));
  ravi.disconnect();
  await new Promise((r) => setTimeout(r, 150));
  await settle({ ...o, ravi: owner }, guest);

  for (const [name, data] of guest.seen) {
    const s = JSON.stringify(data);
    for (const id of strangers) assert.ok(!s.includes(id), `${name} tells a ${kind} about a stranger: ${s.slice(0, 200)}`);
    noSecrets(name, data);
    assert.ok(!/^(work|admin|device|lines|widgets|help|botflow|miniapp|seating|notices|nib)\./.test(name), `${name} reached a ${kind}`);
  }
  assert.ok(hub);
});

test('a guest gets a colleague\'s name, job title, department and presence, and nothing private, wherever people are listed', async () => {
  const { o, owner, priya, ravi, guest, identity, space } = await withGuest();
  await owner.request('admin.org.saveDepartment', { name: 'Piping' });
  const deptId = (await owner.request('org.get')).departments.find((d) => d.name === 'Piping')!.id;
  await owner.request('admin.org.saveDepartment', { name: 'Secret bids' });
  const live = nextEvent<PublicUser>(guest, 'user.updated', (u) => u.id === me(priya) && u.profile.departmentId === deptId);
  await owner.request('admin.org.setProfile', { userId: me(priya), ...PRIVATE, departmentId: deptId, managerId: me(ravi) });
  await priya.request('me.update', { title: 'Lead engineer' });
  await priya.request('me.update', { statusText: 'at the dentist', availability: 'busy' });
  await priya.request('me.update', { ooo: { until: Date.now() + 86400_000, message: 'working on the bid', delegateId: me(ravi) } });
  const pushed = await live;
  await settle(o, guest);

  const check = (where: string, u: PublicUser) => {
    noSecrets(where, u);
    assert.equal(u.displayName, 'Priya', where);
    assert.equal(u.profile.departmentId, deptId, where);
    for (const k of ['phone', 'extension', 'location', 'email', 'employeeId', 'joinedOn', 'birthday', 'managerId'] as const) assert.equal(u.profile[k], null, `${where}: ${k}`);
    assert.deepEqual(u.profile.fields, {}, where);
    assert.ok(!JSON.stringify(u).includes(me(ravi)), `${where} names someone they do not know`);
  };
  check('user.updated', pushed);
  check('the live list', guest.session!.users.find((u) => u.id === me(priya))!);
  const dir = await guest.request('directory.list');
  check('directory.list', dir.users.find((u) => u.id === me(priya))!);
  assert.deepEqual(ids(dir.users), [me(priya), me(guest)].sort());
  assert.deepEqual(dir.online.filter((id) => id !== me(priya) && id !== me(guest)), [], 'who else is online is not told');
  assert.equal(dir.users.find((u) => u.id === me(priya))!.availability, 'busy', 'presence stays');
  noSecrets('the person card', await guest.request('links.preview', { url: `dexconnect://people/${me(priya)}` }).catch(() => null));

  // a fresh sign-in
  const anaId = me(guest);
  guest.disconnect();
  const again = connect(o, identity);
  await until(again, (s) => s.kind === 'ready');
  const s = again.session!;
  check('the session', s.users.find((u) => u.id === me(priya))!);
  assert.deepEqual(ids(s.users), [me(priya), anaId].sort());
  for (const list of [s.online, s.away, s.inRoom, s.inMeeting ?? []]) assert.deepEqual(list.filter((id) => id !== me(priya) && id !== anaId), []);
  assert.equal(s.users.find((u) => u.id === me(priya))!.title, 'Lead engineer');

  // their own record is theirs, in full
  await again.request('me.profile', { phone: '555-0100' });
  assert.equal(again.session!.me.id, anaId);
  assert.equal((await again.request('directory.list')).users.find((u) => u.id === me(again))!.profile.phone, '555-0100');
  // and the office still sees everything
  assert.equal((await ravi.request('directory.list')).users.find((u) => u.id === me(priya))!.profile.phone, PRIVATE.phone);
  assert.ok(space);
});

test('people appear and go from a guest\'s app with the conversations they share', async () => {
  const { o, owner, priya, ravi, guest, space } = await withGuest();
  const known = () => ids(guest.session!.users);
  assert.deepEqual(known(), [me(guest), me(priya)].sort());

  // Ravi joins the Space: the guest's app learns who he is (no more), before anything of his arrives
  await owner.request('admin.org.setProfile', { userId: me(ravi), ...PRIVATE });
  guest.seen.length = 0;
  await priya.request('conv.addMembers', { convId: space.id, userIds: [me(ravi)] });
  await send(ravi, space.id, 'Hello from Ravi');
  await settle(o, guest);
  assert.ok(known().includes(me(ravi)), 'someone who joined is known at once');
  assert.ok(guest.session!.online.includes(me(ravi)), 'with their presence');
  const first = guest.seen.findIndex(([, d]) => JSON.stringify(d).includes(me(ravi)));
  assert.equal(guest.seen[first][0], 'user.added', 'the person comes before what they do');
  noSecrets('user.added', guest.seen);
  const away = nextEvent<{ userId: string; away?: boolean }>(guest, 'presence', (p) => p.userId === me(ravi));
  await ravi.request('me.idle', { idle: true });
  assert.equal((await away).away, true);

  // he leaves it: gone, and quiet from then on
  await priya.request('conv.removeMember', { convId: space.id, userId: me(ravi) });
  await settle(o, guest);
  assert.ok(!known().includes(me(ravi)), 'someone who left is not kept');
  assert.ok(!guest.session!.online.includes(me(ravi)));
  guest.seen.length = 0;
  await ravi.request('me.update', { statusText: 'at the dentist' });
  await ravi.request('me.idle', { idle: false });
  await settle(o, guest);
  assert.deepEqual(guest.seen.filter(([, d]) => JSON.stringify(d).includes(me(ravi))), []);

  // the guest is brought into a second Space and taken out of it again
  const second = await ravi.request('conv.create', { kind: 'space', name: 'Second', private: true, members: [me(priya)] });
  await owner.request('admin.setGuestInviter', { userId: me(ravi), on: true });
  await ravi.request('conv.addMembers', { convId: second.id, userIds: [me(guest)] });
  await settle(o, guest);
  assert.ok(known().includes(me(ravi)));
  await ravi.request('conv.removeMember', { convId: second.id, userId: me(guest) });
  await settle(o, guest);
  assert.deepEqual(known(), [me(guest), me(priya)].sort());
});

test('a guest is refused office data, and gets a cut-down answer where their screens need one', async () => {
  const { owner, priya, ravi, guest, hub } = await withGuest();
  await owner.request('admin.policy.set', { blockedFileTypes: ['exe'], outsideNetworks: [], maxUploadMb: 77 });
  await owner.request('admin.org.saveDepartment', { name: 'Secret bids' });
  await ravi.request('work.checkIn', { mode: 'home', note: 'working on the bid' });

  const p = await guest.request('policy.get');
  assert.equal(p.maxUploadMb, 77);
  assert.ok('editWindowMinutes' in p && 'allowRecording' in p);
  for (const k of ['dlp', 'blockedFileTypes', 'outsideNetworks', 'defaultSpaces', 'personalDevices', 'spaceGuestInvites', 'assistUnattended', 'assistElevated', 'assistPrivacy']) assert.ok(!(k in p), `policy.get gives a guest ${k}`);
  const pushed = nextEvent<Record<string, unknown>>(guest, 'policy.updated');
  await owner.request('admin.policy.set', { maxUploadMb: 78 });
  const now = await pushed;
  assert.equal(now.maxUploadMb, 78);
  assert.ok(!('blockedFileTypes' in now) && !('dlp' in now));

  assert.ok(!JSON.stringify(await guest.request('org.get')).includes('Secret bids'));
  assert.deepEqual((await guest.request('notices.list')).notices, []);
  assert.deepEqual((await guest.request('dec.list', {})).decisions, []);
  assert.deepEqual((await guest.request('speech.vocabulary', {})).words, []);
  // the app asks for these at the start: an empty answer, so no guest sees an error
  for (const op of ['work.team', 'lines.office', 'widgets.list', 'cmd.list', 'actions.list', 'botflow.list', 'botflow.marks', 'flow.list', 'miniapp.list', 'cal.venues', 'help.staff', 'help.mine', 'help.live', 'machine.mine', 'lounge.presence', 'web.list', 'directory.left'] as const) {
    assert.deepEqual(await guest.request(op, {} as never), [], op);
  }
  const at = Date.now();
  for (const [op, d] of [
    ['cal.busy', { userIds: [me(ravi)], from: at, to: at + 1e6 }], ['work.report', {}], ['work.checkIn', { mode: 'office' }], ['cmd.run', { command: 'in', convId: 'x' }],
    ['action.run', { actionId: 'x', messageId: 'y' }], ['graph.ask', { q: 'who' }], ['notices.get', { id: 'x' }], ['help.queue', {}], ['machine.connect', {}], ['seating.get', {}],
    ['graph.answer', { q: 'who' }], ['links.drives.of', { userIds: [me(priya)] }], ['dec.get', { id: 'x' }], ['nib.me', {}], ['botnet.map', {}], ['admin.devices', {}], ['admin.policy.set', { maxUploadMb: 1 }],
    ['brand.new.op', {}],
  ] as Array<[string, Record<string, unknown>]>) await assert.rejects(guest.request(op as never, d as never), (e: Error) => !/internal error/.test(e.message) && !/^unknown/i.test(e.message), op);
  // whose encryption keys: only people they know
  hub.store.db.prepare("UPDATE devices SET enc_key = 'key', enc_sig = 'sig'").run();
  const keys = await guest.request('e2e.keys', { userIds: [me(ravi), me(priya)] });
  assert.deepEqual([...new Set(keys.map((k) => k.userId))], [me(priya)]);
});

test('what a guest does in their conversations still works', async () => {
  const { priya, guest, space } = await withGuest();
  const said = await send(guest, space.id, 'A question') as Message;
  await guest.request('msg.react', { messageId: said.id, emoji: '👍', on: true });
  await guest.request('msg.edit', { messageId: said.id, body: 'A better question' });
  const got = nextEvent<Message>(guest, 'msg.new', (m) => m.authorId === me(priya));
  const reply = await send(priya, space.id, 'An answer') as Message;
  await got;
  await guest.request('conv.read', { convId: space.id, messageId: reply.id });
  const direct = await guest.request('conv.create', { kind: 'direct', members: [me(priya)] });
  assert.equal(direct.kind, 'direct');
  const room = await guest.request('room.start', { convId: space.id, video: false });
  await priya.request('room.join', { roomId: room.id });
  await guest.request('room.leave', { roomId: room.id });
  for (const [op, d] of [['conv.list', undefined], ['msg.list', { convId: space.id }], ['search', { q: 'answer' }], ['file.list', { convId: space.id }], ['activity.list', {}], ['activity.tracks', undefined], ['emoji.list', undefined],
    ['sticker.list', undefined], ['me.devices', undefined], ['desk.saved', undefined], ['remind.list', undefined], ['sched.list', undefined], ['cal.list', { from: 0, to: 1 }], ['meet.recent', {}], ['notify.keywords.get', undefined],
    ['people.common', { userId: me(priya) }], ['remote.info', undefined], ['lounge.list', {}], ['push.key', undefined], ['waiting.list', undefined], ['room.ice', undefined], ['conv.deleted.list', undefined]] as Array<[string, unknown]>) {
    await guest.request(op as never, d as never);
  }
});

test('a guest cannot use the office\'s bots, nor reach their webhooks; a bot shared with their Space works, and tells them of no one else', async (t) => {
  const { owner, priya, ravi, guest, space } = await withGuest();
  const asked: string[] = [];
  const server = http.createServer((req, res) => { let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => { asked.push(raw); res.setHeader('content-type', 'application/json'); res.end('{"text":"Office answer"}'); }); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const visit = { title: 'Site visit', command: 'sitevisit', keywords: ['site visit'], steps: [{ id: 'host', label: 'Host', prompt: 'Whom do you visit?', input: { kind: 'person' } }], finish: [{ do: 'post', to: 'origin', text: 'Visit to {{host}}' }] };
  const bot = async (name: string) => {
    const { bot: b } = await owner.request('admin.bots.create', { name });
    await owner.request('admin.bots.commands', { userId: b.id, webhookUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, commands: [{ command: `ask${name.toLowerCase()}`, description: 'Ask' }] });
    await priya.request('conv.addMembers', { convId: space.id, userIds: [b.id] });
    return b;
  };
  const plain = await bot('Records');
  const desk = await bot('Visits');
  await owner.request('admin.botflows.save', { botId: desk.id, definition: { ...visit, name: 'site-visit' } as never });
  assert.ok((await priya.request('botflow.list')).some((f) => f.name === 'site-visit'));
  assert.deepEqual(await guest.request('botflow.list'), []);
  await assert.rejects(guest.request('botflow.start', { flow: 'site-visit' }), /not available|not found/);
  for (const b of [plain, desk]) {
    const dm = await guest.request('conv.create', { kind: 'direct', members: [b.id] });
    const told = nextEvent<Message>(guest, 'msg.new', (m) => m.convId === dm.id && m.authorId === b.id);
    await send(guest, dm.id, 'site visit');
    assert.match((await told).body, /for people in the office/);
  }
  assert.deepEqual(asked, [], 'no office webhook was called for a guest');
  assert.deepEqual(await guest.request('botflow.sessions'), []);

  // shared with the Space on purpose: theirs to use, with the people they know
  const made = await priya.request('botflow.make', { definition: { ...visit, name: 'visits', title: 'Gate pass', command: undefined } as never, scope: 'space', spaceId: space.id });
  assert.deepEqual((await guest.request('botflow.list')).map((f) => f.name), [made.name]);
  await guest.request('conv.create', { kind: 'direct', members: [made.botId] });
  await guest.request('botflow.start', { flow: made.name });
  const [s] = await guest.request('botflow.sessions');
  await assert.rejects(guest.request('botflow.answer', { sessionId: s.id, stepId: 'host', value: 'Ravi' }), /No one/);
  await assert.rejects(guest.request('botflow.answer', { sessionId: s.id, stepId: 'host', value: me(ravi) }), /No one/);
  await guest.request('botflow.answer', { sessionId: s.id, stepId: 'host', value: 'Priya' });
});

test('an event nobody has ruled on never reaches a guest, whoever it was meant for', async () => {
  const { o, hub, guest } = await withGuest();
  guest.seen.length = 0;
  const h = hub as unknown as { emit(n: string, d: unknown, to: unknown): void; deliver(u: string[], n: string, d: () => unknown): void };
  h.emit('brand.new', { a: 1 }, 'everyone');
  h.emit('work.updated', { userId: me(guest) } as unknown as WorkState, 'everyone');
  h.deliver([me(guest)], 'brand.new', () => ({ a: 1 }));
  await settle(o, guest);
  assert.deepEqual(guest.seen, []);
});

test('someone who joins later makes a new list of people: the browser app redraws names only for a new list', async () => {
  const { o, priya, guest, ravi, space } = await withGuest();
  const before = guest.session!.users;
  await priya.request('conv.addMembers', { convId: space.id, userIds: [me(ravi)] });
  await settle(o, guest);
  assert.ok(guest.session!.users.some((u) => u.id === me(ravi)), 'the guest hears of him');
  assert.notEqual(guest.session!.users, before);
  assert.ok(!before.some((u) => u.id === me(ravi)), 'the old list is left as it was');
});
