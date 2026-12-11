// The bridge from Dexterity One into Nib (docs/ONE-DAYLOG.md, "The bridge"): a person's day read fresh from One's
// /api/connect/person/read, and leave / permission asked in One, against a fake One over https with its own certificate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { office, me } from './office.ts';
import { loadOrCreateCertificate } from '../src/tls.ts';
import { oneDayFrom, officeTime } from '../src/onelink.ts';
import { localDate } from '../src/work.ts';

// today, as the hub reads it: a fixed date stops matching the hub's own "today" the day after it was written
const DAY = localDate(Date.now());
const raw = (over: Record<string, unknown> = {}) => ({
  day: DAY, working: true, holiday: null, on_leave: false, perms_left: 2, leave_types: ['Casual', 'Sick', 'Comp-off'],
  attendance: { first_in: `${DAY}T09:58:00`, last_out: null, flags: ['late'], late_min: 18, status: 'ok' },
  permissions: [], leaves: [],
  tasks: [
    { id: 7, name: 'Check ISO-1001 rev B', job: 'P-12', status: 'In progress', due: '2026-12-12', assigned_by: 'Ravi', done: false, minutes_today: 95, running_since: `${DAY}T10:05:00` },
    { id: 8, name: 'MTO area 4', job: null, status: 'Done', due: null, assigned_by: null, done: true, done_at: `${DAY}T12:00:00`, minutes_today: 40, running_since: null },
  ],
  timer: { task_id: 7, name: 'Check ISO-1001 rev B', job: 'P-12', since: `${DAY}T10:05:00` },
  ...over,
});

test('One’s day is mapped as sent: the late ask, tasks and timer; nothing One did not send is made up', () => {
  const d = oneDayFrom(raw(), DAY, 5);
  assert.deepEqual(d.ask, { kind: 'late', minutes: 18, at: `${DAY}T09:58:00` });
  assert.deepEqual(d.tasks.map((t) => [t.id, t.job, t.assignedBy, t.done, t.minutesToday, !!t.runningSince]), [[7, 'P-12', 'Ravi', false, 95, true], [8, null, null, true, 40, false]]);
  // One's times are the office's wall clock: the hub turns them into a moment in its own (the office's) zone, so an app in
  // another time zone counts the running minutes from the right moment
  const [y, mo, dd] = DAY.split('-').map(Number);
  assert.deepEqual(d.timer, { taskId: 7, name: 'Check ISO-1001 rev B', job: 'P-12', since: `${DAY}T10:05:00`, sinceAt: new Date(y, mo - 1, dd, 10, 5, 0).getTime() });
  assert.equal(officeTime('2026-03-01T23:59'), new Date(2026, 2, 1, 23, 59, 0).getTime());
  for (const junk of ['yesterday', '', null, 5, '2026-13-45']) assert.equal(officeTime(junk), null);
  assert.equal(d.permsLeft, 2);
  assert.equal(d.at, 5);
  // garbage or an empty answer: an empty day, no ask, no tasks
  for (const junk of [null, 'x', {}, { tasks: 'no', attendance: 4, timer: { name: 'x' } }]) {
    const e = oneDayFrom(junk, DAY, 1);
    assert.deepEqual([e.ask, e.tasks, e.timer, e.requests, e.firstIn, e.permsLeft], [null, [], null, [], null, null]);
  }
});

test('an ask is not repeated once One has the request, the day is excused or the person is on leave', () => {
  const pending = oneDayFrom(raw({ permissions: [{ id: 3, day: DAY, kind: 'late', minutes: 18, status: 'Pending' }] }), DAY, 1);
  assert.equal(pending.ask, null);
  assert.deepEqual(pending.requests, [{ id: 3, kind: 'permission', what: 'Late 18 min', from: DAY, to: DAY, status: 'Pending' }]);
  // a rejected permission leaves the flag open, as in One
  assert.equal(oneDayFrom(raw({ permissions: [{ id: 3, day: DAY, kind: 'late', minutes: 18, status: 'Rejected' }] }), DAY, 1).ask?.kind, 'late');
  assert.equal(oneDayFrom(raw({ attendance: { flags: ['late'], late_min: 18, status: 'excused' } }), DAY, 1).ask, null);
  assert.equal(oneDayFrom(raw({ on_leave: true }), DAY, 1).ask, null);
  const absent = { attendance: { first_in: null, flags: ['absent'], late_min: 0, status: 'ok' } };
  assert.deepEqual(oneDayFrom(raw(absent), DAY, 1).ask, { kind: 'absent' });
  const applied = oneDayFrom(raw({ ...absent, leaves: [{ id: 9, type: 'Casual', half: '', from_date: DAY, to_date: DAY, status: 'Pending' }] }), DAY, 1);
  assert.equal(applied.ask, null);
  assert.deepEqual(applied.requests, [{ id: 9, kind: 'leave', what: 'Casual', from: DAY, to: DAY, status: 'Pending' }]);
  assert.deepEqual(oneDayFrom(raw({ attendance: { first_in: `${DAY}T09:00:00`, flags: ['missing_out'], late_min: 0, status: 'ok' } }), DAY, 1).ask, { kind: 'missing_out' });
});

async function fakeOne() {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-one-'));
  const cert = loadOrCreateCertificate(certDir, 'one.office.test');
  const seen: Array<{ path: string; body: Record<string, unknown> }> = [];
  // `old`: a One from before the bridge, which knows the day-sheet paths only and answers any other path as it does a stranger
  const state: { status: number; day: Record<string, unknown>; refuse: string | null; old: boolean } = { status: 200, day: raw(), refuse: null, old: false };
  const srv = https.createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const body = JSON.parse(b || '{}') as Record<string, unknown>;
      seen.push({ path: req.url ?? '', body });
      const send = (st: number, x: unknown) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
      if (state.status !== 200) return send(state.status, { error: 'away' });
      const p = (req.url ?? '').replace('/api/connect/', '');
      const known = state.old ? ['dlog/read', 'dlog/write'] : ['dlog/read', 'dlog/write', 'hello', 'link/find', 'person/read', 'office/read', 'permission/apply', 'leave/apply'];
      if (!known.includes(p)) return send(401, { error: 'login required' });
      if (req.headers.authorization !== 'Bearer dxo_testtoken_0123456789abcdef') return send(401, { error: 'the token from Dexterity One is missing or was withdrawn' });
      if (p === 'hello') return send(200, { bridge: 3, office: 'a1b2c3d4e5f60718', perm_max_min: 60 });
      if (p === 'link/find') return body.email === 'priya@dexterity.example' ? send(200, { id: 11, name: 'Priya' }) : send(200, { id: null, why: 'none' });
      if (p === 'office/read') return send(200, { day: body.day, office: 'a1b2c3d4e5f60718', working: true, people: [{ uid: 11, first_in: null, last_out: null, flags: [], leave: null, site: false, tasks_open: 0, tasks_done: 0, minutes: 0, running: null, tasks: [] }], leaves: [], gone: [] });
      if (state.old ? body.email !== 'priya@dexterity.example' : body.uid !== 11) return send(state.old ? 404 : 403, { error: state.old ? 'no active person in Dexterity One has that email' : 'this person is not linked from Connect' });
      if (p === 'dlog/read') return send(200, { entries: [] });
      if (req.url === '/api/connect/person/read') return send(200, state.day);
      if (state.refuse) return send(400, { error: state.refuse });
      if (req.url === '/api/connect/permission/apply') { state.day = raw({ permissions: [{ id: 3, day: body.day, kind: body.kind, minutes: 18, status: 'Pending' }] }); return send(200, { id: 3, left: 1 }); }
      if (req.url === '/api/connect/leave/apply') { state.day = raw({ leaves: [{ id: 9, type: body.type, half: body.half, from_date: body.from_date, to_date: body.to_date, status: 'Pending' }] }); return send(200, { id: 9 }); }
      send(401, { error: 'login required' });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  const settings = JSON.stringify({ one: { url: `https://127.0.0.1:${port}`, fingerprint: cert.fingerprint.replace(/:/g, '').toLowerCase(), token: 'dxo_testtoken_0123456789abcdef' } });
  const close = () => { srv.closeAllConnections(); srv.close(); fs.rmSync(certDir, { recursive: true, force: true }); };
  return { seen, state, settings, close };
}

test('Nib reads a person’s day from One; One away gives an error and no day; a second device shares the read', async () => {
  const o = await office();
  const { owner, priya, ravi } = o;
  const one = await fakeOne();
  try {
    assert.deepEqual(await priya.request('nib.one.day'), { linked: false, day: null, error: null });
    await owner.request('admin.one.set', { settings: one.settings });
    // no email in the Directory: not linked to anyone in One, so nothing of anyone's is read, and the app shows how to link
    assert.deepEqual(await priya.request('nib.one.day'), { linked: true, day: null, error: null, needLink: true });
    assert.ok(!one.seen.some((s) => /person|link/.test(s.path)), 'One is asked what it offers, and nothing about anyone');
    await owner.request('admin.org.setProfile', { userId: me(priya), email: 'priya@dexterity.example' });
    await owner.request('admin.org.setProfile', { userId: me(ravi), email: 'ravi@dexterity.example' });

    one.state.status = 503;
    const away = await priya.request('nib.one.day');
    assert.equal(away.day, null);
    assert.match(away.error ?? '', /Dexterity One answered 503/);
    one.state.status = 200;

    const a = await priya.request('nib.one.day');
    assert.equal(a.error, null);
    assert.equal(a.day?.ask?.kind, 'late');
    assert.equal(a.day?.tasks.length, 2);
    assert.equal(a.day?.timer?.taskId, 7);
    const calls = one.seen.length;
    await priya.request('nib.one.day');
    assert.equal(one.seen.length, calls, 'within 30 s the same reading is shared, One is not asked twice');
    // someone One does not know: no day, nothing of anyone's, and how to link
    assert.deepEqual(await ravi.request('nib.one.day'), { linked: true, day: null, error: null, needLink: true });
  } finally { one.close(); }
});

test('a permission or leave asked in Nib is made in One as the person; One’s refusal is passed on; the day is read again', async () => {
  const o = await office();
  const { owner, priya } = o;
  const one = await fakeOne();
  try {
    await owner.request('admin.one.set', { settings: one.settings });
    await owner.request('admin.org.setProfile', { userId: me(priya), email: 'priya@dexterity.example' });
    assert.equal((await priya.request('nib.one.day')).day?.ask?.kind, 'late');
    await assert.rejects(priya.request('nib.one.permission', { kind: 'late', reason: ' ' }), /Give a reason/);
    one.state.refuse = 'no permissions left this month (2 used): this day is counted as loss of pay';
    await assert.rejects(priya.request('nib.one.permission', { kind: 'late', reason: 'Bus broke down' }), /Dexterity One: no permissions left this month/);
    one.state.refuse = null;
    const after = await priya.request('nib.one.permission', { kind: 'late', day: DAY, reason: 'Bus broke down' });
    const sent = one.seen.filter((s) => s.path === '/api/connect/permission/apply').at(-1)!;
    // who in Connect asked goes along, for One's audit line
    assert.deepEqual(sent.body, { kind: 'late', day: DAY, reason: 'Bus broke down', uid: 11, actor: 'Priya (dex\\priya)' });
    // leaving early: One cannot work the minutes out, so they are asked for and sent
    const before = one.seen.length;
    await assert.rejects(priya.request('nib.one.permission', { kind: 'early', day: DAY, reason: 'Dentist' }), /how many minutes early/);
    await assert.rejects(priya.request('nib.one.permission', { kind: 'early', day: DAY, reason: 'Dentist', minutes: 0 }), /1 to 60 minutes/);
    assert.equal(one.seen.length, before, 'One is not asked without them');
    await priya.request('nib.one.permission', { kind: 'early', day: DAY, reason: 'Dentist', minutes: 30 });
    assert.equal(one.seen.findLast((x) => x.path.endsWith('/permission/apply'))!.body.minutes, 30);
    assert.equal(after.day?.ask, null, 'read again after asking, not from the earlier reading');
    assert.equal(after.day?.requests[0]?.status, 'Pending');

    await assert.rejects(priya.request('nib.one.leave', { type: 'Casual', from: 'tomorrow', to: DAY }), /kind of leave and its dates/);
    const l = await priya.request('nib.one.leave', { type: 'Casual', from: DAY, to: DAY, reason: 'Family' });
    assert.deepEqual(one.seen.findLast((x) => x.path.endsWith('/leave/apply'))!.body, { type: 'Casual', from_date: DAY, to_date: DAY, half: '', reason: 'Family', uid: 11, actor: 'Priya (dex\\priya)' });
    assert.deepEqual(l.day?.requests.map((r) => [r.kind, r.what, r.status]), [['leave', 'Casual', 'Pending']]);
  } finally { one.close(); }
});

test('a One from before the bridge: Nib says so, asks it for nothing more, and leave is noted in Connect as before', async () => {
  const o = await office();
  const { owner, priya, hub } = o;
  const one = await fakeOne();
  try {
    one.state.old = true;
    await owner.request('admin.one.set', { settings: one.settings });
    await owner.request('admin.org.setProfile', { userId: me(priya), email: 'priya@dexterity.example' });
    const a = await priya.request('nib.one.day');
    assert.equal(a.day, null);
    assert.match(a.error ?? '', /older than the bridge/);
    assert.doesNotMatch(a.error ?? '', /token/, 'an older One is not a refused token');
    await assert.rejects(priya.request('nib.one.permission', { kind: 'late', reason: 'Bus' }), /older than the bridge/);
    // found out by asking One what it offers and then checking the token on a path every One has
    assert.deepEqual([...new Set(one.seen.map((s) => s.path.replace('/api/connect/', '')))], ['hello', 'dlog/read']);
    const asked = one.seen.length;
    // leave works as it did before the bridge, from an old app (no viaOne) and a new one alike
    const tomorrow = (() => { const d = new Date(); d.setDate(d.getDate() + 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
    const r = await priya.request('nib.leave', { kind: 'annual', from: tomorrow, to: tomorrow });
    assert.ok(r.leave, 'noted here');
    assert.ok(!r.done.includes('one-asked'));
    assert.equal((await priya.request('nib.me')).one?.bridge, false);
    const m = await priya.request('nib.leave.cancel', { id: r.leave!.id });
    assert.equal(m.leave, null);
    await hub.nib.oneSync(true);
    assert.equal(one.seen.length, asked, 'within two minutes an older One is not asked again');
    assert.ok(!one.seen.some((s) => /leave|office|person/.test(s.path)));
    // One is updated: noticed within two minutes, without anyone pasting settings again
    one.state.old = false;
    hub.nib.setClock(Date.now() + 121_000);
    assert.equal((await priya.request('nib.one.day')).day?.tasks.length, 2);
  } finally { hub.nib.setClock(null); one.close(); }
});

test('a withdrawn token is told from an older One', async () => {
  const o = await office();
  const { owner, priya } = o;
  const one = await fakeOne();
  try {
    await owner.request('admin.one.set', { settings: one.settings.replace('dxo_testtoken_0123456789abcdef', 'dxo_anothertoken_0123456789abcd') });
    await owner.request('admin.org.setProfile', { userId: me(priya), email: 'priya@dexterity.example' });
    const a = await priya.request('nib.one.day');
    assert.match(a.error ?? '', /refused the token/);
    one.state.old = true;
    assert.match((await priya.request('nib.one.day')).error ?? '', /refused the token/);
  } finally { one.close(); }
});
