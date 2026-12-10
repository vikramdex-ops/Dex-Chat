// Dexterity One as the record of leave, approvals and attendance (docs/ONE-DAYLOG.md, "The bridge"): Nib's leave notes
// follow One's leave, requests are decided from either app, and the register, a lead's card and who's in carry One's side.
// Against a fake One that keeps leave and permissions the way One does (a cancelled leave is simply gone).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { NibCard } from '@dex/core';
import { office, me } from './office.ts';
import { loadOrCreateCertificate } from '../src/tls.ts';
import { localDate } from '../src/work.ts';
import { oneOfficeFrom } from '../src/onelink.ts';

const today = localDate(Date.now());
const plus = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return localDate(d.getTime()); };
const EMAIL = { priya: 'priya@dexterity.example', ravi: 'ravi@dexterity.example', owner: 'owner@dexterity.example' };

interface Leave { id: number; email: string; type: string; from_date: string; to_date: string; half: string; status: string; reason: string }
interface Perm { id: number; email: string; day: string; kind: string; minutes: number; status: string }

/** One, as far as the bridge sees it. ravi leads priya; owner is the final approver ("PE"). */
async function fakeOne() {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-one-'));
  const cert = loadOrCreateCertificate(certDir, 'one.office.test');
  const leaves: Leave[] = [];
  const perms: Perm[] = [];
  const known = new Set(Object.values(EMAIL));
  const people: Record<string, Record<string, unknown>> = {};
  // `old`: a One from before the bridge. `decide`: One's switch for approving from Connect. `office`: a broken office answer
  const state = { status: 200, calls: [] as string[], bodies: [] as Array<{ path: string; body: Record<string, unknown> }>, old: false, decide: true, office: null as null | 'noleaves' | 'wrongday' | 'badrow' | 'empty' };
  let next = 100;
  const lead = (email: string) => email === EMAIL.ravi;
  const pe = (email: string) => email === EMAIL.owner;
  const srv = https.createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const body = JSON.parse(b || '{}') as Record<string, unknown>;
      const send = (st: number, x: unknown) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
      state.calls.push(req.url ?? '');
      const p = (req.url ?? '').replace('/api/connect/', '');
      state.bodies.push({ path: p, body });
      if (state.status !== 200) return send(state.status, { error: 'away' });
      // a path this One does not have is answered as any stranger is, whatever the token (as the real server does)
      const paths = state.old ? ['dlog/read', 'dlog/write'] : ['dlog/read', 'dlog/write', 'hello', 'person/read', 'office/read', 'leave/apply', 'permission/apply', 'leave/decide', 'permission/decide', 'leave/cancel'];
      if (!paths.includes(p)) return send(401, { error: 'login required' });
      if (req.headers.authorization !== 'Bearer dxo_testtoken_0123456789abcdef') return send(401, { error: 'the token from Dexterity One is missing or was withdrawn' });
      const email = String(body.email ?? '').toLowerCase();
      if (p === 'hello') return send(200, { bridge: 2, decide: state.decide, perm_max_min: 60 });
      if (p === 'dlog/read') return known.has(email) ? send(200, { entries: [] }) : send(404, { error: 'no active person in Dexterity One has that email' });
      if (p === 'office/read') {
        if (state.office === 'empty') return send(200, {});
        if (state.office === 'noleaves') return send(200, { day: body.day, working: true, people: [] });
        if (state.office === 'wrongday') return send(200, { day: '2020-01-01', working: true, people: [], leaves: [] });
        if (state.office === 'badrow') return send(200, { day: body.day, working: true, people: [], leaves: [...leaves.filter((l) => l.to_date >= String(body.day)).slice(1), { id: 'x', email: 'priya@dexterity.example' }] });
        return send(200, {
          day: body.day, working: true,
          people: [...known].map((e) => ({ email: e, first_in: null, last_out: null, flags: [], leave: leaves.some((l) => l.email === e && l.status === 'Approved' && l.from_date <= today && l.to_date >= today) ? 'day' : null, site: false, tasks_open: 0, tasks_done: 0, minutes: 0, running: null, tasks: [], ...(people[e] ?? {}) })),
          leaves: leaves.filter((l) => l.to_date >= String(body.day)).map(({ reason: _r, ...l }) => l),
        });
      }
      if (!known.has(email)) return send(404, { error: 'no active person in Dexterity One has that email' });
      if (p === 'person/read') {
        const wait = [
          ...leaves.filter((l) => l.email !== email && ((l.status === 'Pending' && lead(email)) || ((l.status === 'Pending' || l.status === 'Lead approved') && pe(email))))
            .map((l) => ({ kind: 'leave', id: l.id, who: l.email.split('@')[0], email: l.email, status: l.status, title: `${l.type} leave`, from: l.from_date, to: l.to_date, days: 1, reason: l.reason })),
          ...perms.filter((x) => x.email !== email && ((x.status === 'Pending' && lead(email)) || ((x.status === 'Pending' || x.status === 'Lead approved') && pe(email))))
            .map((x) => ({ kind: 'permission', id: x.id, who: x.email.split('@')[0], email: x.email, status: x.status, title: `Late arrival, ${x.minutes} min`, from: x.day, to: x.day, days: null, reason: 'Bus' })),
        ];
        return send(200, { day: body.day, working: true, on_leave: false, attendance: null, perms_left: 3, leave_types: ['Casual', 'Sick', 'Comp-off'], tasks: [], timer: null, decide: state.decide, perm_max_min: 60,
          leaves: leaves.filter((l) => l.email === email), permissions: perms.filter((x) => x.email === email), approvals: wait });
      }
      if (p === 'leave/apply') {
        if (body.type === 'Sick' && !body.reason) return send(400, { error: 'a reason is required for sick leave' });
        if (leaves.some((l) => l.email === email && l.status !== 'Rejected' && l.from_date <= String(body.to_date) && l.to_date >= String(body.from_date))) return send(400, { error: 'you already have leave on some of these dates' });
        const l: Leave = { id: next++, email, type: String(body.type), from_date: String(body.from_date), to_date: String(body.to_date), half: String(body.half ?? ''), status: 'Pending', reason: String(body.reason ?? '') };
        leaves.push(l);
        return send(200, { id: l.id });
      }
      if (p === 'leave/cancel') {
        const i = leaves.findIndex((l) => l.id === body.id);
        if (i < 0) return send(404, { error: 'not found' });
        const l = leaves[i];
        if (l.email !== email && !state.decide) return send(403, { error: "cancelling someone else's leave from Connect is switched off in Dexterity One: do it here" });
        if (!(pe(email) || (l.email === email && (l.status === 'Pending' || l.status === 'Lead approved')))) return send(403, { error: 'you can only cancel your own requests before the final decision' });
        leaves.splice(i, 1);
        return send(200, { ok: true });
      }
      if (p === 'leave/decide' || p === 'permission/decide') {
        const r = (p === 'leave/decide' ? leaves : perms).find((x) => x.id === body.id) as Leave | Perm | undefined;
        if (!state.decide) return send(403, { error: 'approving from Connect is switched off in Dexterity One: decide it here' });
        if (!r) return send(404, { error: 'not found' });
        if (r.email === email) return send(403, { error: 'you cannot approve your own leave' });
        let to: string;
        if (r.status === 'Pending' && lead(email)) to = body.action === 'approve' ? 'Lead approved' : 'Rejected';
        else if ((r.status === 'Pending' || r.status === 'Lead approved') && pe(email)) to = body.action === 'approve' ? 'Approved' : 'Rejected';
        else return send(403, { error: 'this request is not waiting for you' });
        r.status = to;
        return send(200, { ok: true, status: to });
      }
      send(401, { error: 'login required' });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  const settings = JSON.stringify({ one: { url: `https://127.0.0.1:${port}`, fingerprint: cert.fingerprint.replace(/:/g, '').toLowerCase(), token: 'dxo_testtoken_0123456789abcdef' } });
  const close = () => { srv.closeAllConnections(); srv.close(); fs.rmSync(certDir, { recursive: true, force: true }); };
  const add = (l: Partial<Leave> & { email: string }) => { const x: Leave = { id: next++, type: 'Casual', from_date: today, to_date: today, half: '', status: 'Approved', reason: '', ...l }; leaves.push(x); return x; };
  return { leaves, perms, people, known, state, settings, close, add, nextId: () => next++ };
}

/** `seed`: the first read of One is already behind us (it tells nobody; a test about that read passes false). */
async function setup(link = true, seed = true) {
  const o = await office();
  const { owner, priya, ravi, hub } = o;
  await owner.request('admin.nib.set', {
    givers: [{ userId: me(ravi), kind: 'area', scope: 'Area 4' }], managers: [me(owner)], workdays: [0, 1, 2, 3, 4, 5, 6],
    projects: [{ code: 'P-12', name: 'Refinery revamp' }], startPromptAt: '09:45', wrapAt: '18:00', digestAt: '19:00', followUpAt: '21:00', nudgeLimit: 3,
  });
  for (const [c, email] of [[priya, EMAIL.priya], [ravi, EMAIL.ravi], [owner, EMAIL.owner]] as const) await owner.request('admin.org.setProfile', { userId: me(c), email });
  const one = await fakeOne();
  if (link) await owner.request('admin.one.set', { settings: one.settings });
  if (link && seed) await hub.nib.oneSync(true);
  const posts = (uid: string, kind: string) => (hub.store.db.prepare('SELECT ref FROM nib_posts WHERE kind = ? AND user_id = ?').all(kind, uid) as Array<{ ref: string }>).map((r) => r.ref);
  const notes = (uid: string) => (hub.store.db.prepare('SELECT id, kind, from_date, to_date, half, cover_id, cancelled, event_id FROM nib_leave WHERE user_id = ? ORDER BY created_at').all(uid) as Array<{ id: string; kind: string; from_date: string; to_date: string; half: string | null; cover_id: string | null; cancelled: number; event_id: string | null }>);
  const live = (uid: string) => notes(uid).filter((n) => !n.cancelled);
  const lines = (uid: string) => (hub.store.db.prepare(`SELECT ref FROM nib_posts WHERE kind = 'line' AND user_id = ?`).all(uid) as Array<{ ref: string }>).map((r) => r.ref);
  const user = async (c: typeof priya, id: string) => (await c.request('directory.list')).users.find((x) => x.id === id)!;
  return { ...o, one, notes, live, lines, posts, user };
}

test('One’s office read is used whole or not at all: another day, a missing list or a leave that cannot be read is refused', () => {
  const ok = { day: today,
    people: [{ email: 'A@x.com', first_in: `${today}T09:31:00`, leave: 'First half', site: true, tasks_open: 3, tasks_done: 1, minutes: 95.4, running: 'ISO',
      tasks: [{ id: 4, name: 'ISO', job: 'P-12', done: false, minutes: 95, running: true, assigned_by: 'Ravi' }, { name: 'no id' }, { id: 5 }] }, { first_in: 'x' }, { email: 'nobody' }],
    leaves: [{ id: 1, email: 'a@x.com', type: 'Casual', from_date: today, to_date: today, half: 'Second half', status: 'Approved' }] };
  const o = oneOfficeFrom(ok, today, 7);
  assert.deepEqual(o.people, [{ email: 'a@x.com', firstIn: `${today}T09:31:00`, leave: 'half', site: true, tasksOpen: 3, tasksDone: 1, minutes: 95, running: 'ISO',
    tasks: [{ id: 4, name: 'ISO', job: 'P-12', done: false, minutes: 95, running: true, assignedBy: 'Ravi' }] }], 'a person without an email is left out, the rest stands');
  assert.deepEqual(o.leaves, [{ id: 1, email: 'a@x.com', type: 'Casual', from: today, to: today, half: 'pm', status: 'Approved' }]);
  const leave = ok.leaves[0];
  for (const bad of [null, 4, {}, [], { people: 'x', leaves: {} }, { ...ok, day: plus(1) }, { ...ok, day: undefined }, { ...ok, leaves: undefined }, { ...ok, people: undefined }, { ...ok, leaves: {} },
    { ...ok, leaves: [leave, { ...leave, id: 0 }] }, { ...ok, leaves: [{ ...leave, from_date: 'soon' }] }, { ...ok, leaves: [{ ...leave, status: undefined }] }, { ...ok, leaves: [{ ...leave, email: 'x' }] },
    { ...ok, leaves: [{ ...leave, from_date: plus(2) }] }, { ...ok, leaves: [leave, leave] }, { ...ok, leaves: [leave, 'x'] }]) {
    assert.throws(() => oneOfficeFrom(bad, today, 1), /cannot be used/, JSON.stringify(bad)?.slice(0, 80));
  }
});

test('a leave approved in One gets one leave note: away, calendar, lead told; reading again makes nothing more', async () => {
  const { hub, priya, ravi, one, live, lines, user } = await setup();
  try {
    one.add({ email: EMAIL.priya, from_date: today, to_date: plus(1) });
    one.add({ email: EMAIL.priya, from_date: plus(10), to_date: plus(10), status: 'Pending' });
    one.add({ email: EMAIL.priya, from_date: plus(20), to_date: plus(20), status: 'Rejected' });
    one.add({ email: 'stranger@dexterity.example', from_date: today, to_date: today });
    await hub.nib.oneSync(true);
    const n = live(me(priya));
    assert.deepEqual(n.map((x) => [x.kind, x.from_date, x.to_date]), [['annual', today, plus(1)]], 'only the approved leave, once');
    assert.ok(n[0].event_id, 'the calendar is blocked');
    assert.match((await user(ravi, me(priya))).statusText ?? '', /^On leave/);
    assert.equal((await priya.request('nib.me')).leave?.id, n[0].id);
    // One sends its own notice of the approval: Nib adds no second one to the person. The lead is told by Nib's leave card, once
    assert.deepEqual(lines(me(priya)).filter((r) => r.startsWith('one-leave')), []);
    // again, and again after One renumbers nothing: still one note, one line, one calendar entry
    await hub.nib.oneSync(true);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1);
    assert.equal(live(me(priya))[0].id, n[0].id);
  } finally { one.close(); }
});

test('asked in Nib: the request is made in One, nothing is noted until One approves, then the cover and handover chosen are used', async () => {
  const { hub, owner, priya, ravi, one, live } = await setup();
  try {
    const r = await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(2), to: plus(3), coverId: me(ravi), handover: 'Area 4: sheets 4-10', leadIds: [me(ravi)], reason: 'Family function' });
    assert.deepEqual(r, { leave: null, done: ['one-asked'] });
    assert.deepEqual(one.leaves.map((l) => [l.email, l.type, l.from_date, l.to_date, l.status, l.reason]), [[EMAIL.priya, 'Casual', plus(2), plus(3), 'Pending', 'Family function']]);
    assert.equal(live(me(priya)).length, 0, 'no note while One has not approved');
    assert.equal((await priya.request('nib.me')).leave, null);
    // the same days asked again: One refuses, in its words, and nothing is made
    await assert.rejects(priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(3), to: plus(3) }), /Dexterity One: you already have leave on some of these dates/);
    // sick leave without a reason: One's rule, not Nib's
    await assert.rejects(priya.request('nib.leave', { viaOne: true, kind: 'sick', from: plus(8), to: plus(8) }), /a reason is required for sick leave/);
    assert.equal(one.leaves.length, 1);

    // the lead approves from Connect, then the management: each step is One's
    let d = await ravi.request('nib.one.day');
    assert.deepEqual(d.day?.approvals.map((a) => [a.kind, a.who, a.status]), [['leave', 'priya', 'Pending']]);
    d = await ravi.request('nib.one.decide', { kind: 'leave', id: one.leaves[0].id, action: 'approve' });
    assert.equal(one.leaves[0].status, 'Lead approved');
    assert.deepEqual(d.day?.approvals, [], 'no longer waiting for the lead');
    assert.equal(live(me(priya)).length, 0, 'lead approved is not approved');
    await owner.request('nib.one.decide', { kind: 'leave', id: one.leaves[0].id, action: 'approve' });
    assert.equal(one.leaves[0].status, 'Approved');
    const n = live(me(priya));
    assert.deepEqual(n.map((x) => [x.from_date, x.to_date, x.cover_id]), [[plus(2), plus(3), me(ravi)]], 'noted at once, with the cover chosen when asking');
    const cover = await ravi.request('nib.card', { kind: 'cover', ref: n[0].id }) as Extract<NibCard, { kind: 'cover' }>;
    assert.equal(cover.leave.handover, 'Area 4: sheets 4-10');
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM one_leave_plans').get()!.n, 0);
  } finally { one.close(); }
});

test('decided in One first: Connect is told so by One and changes nothing; a rejection drops what was chosen', async () => {
  const { hub, owner, priya, ravi, one, live } = await setup();
  try {
    await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(2), to: plus(2), coverId: me(ravi) });
    const id = one.leaves[0].id;
    assert.equal((await ravi.request('nib.one.day')).day?.approvals.length, 1);
    one.leaves[0].status = 'Rejected';   // rejected in One while Ravi's Nib still shows it
    await assert.rejects(ravi.request('nib.one.decide', { kind: 'leave', id, action: 'approve' }), /Dexterity One: this request is not waiting for you/);
    assert.equal(one.leaves[0].status, 'Rejected');
    await assert.rejects(priya.request('nib.one.decide', { kind: 'leave', id, action: 'approve' }), /this request is not waiting for you|cannot approve your own/);
    await assert.rejects(ravi.request('nib.one.decide', { kind: 'leave', id: 9999, action: 'approve' }), /Dexterity One: not found/);
    await assert.rejects(ravi.request('nib.one.decide', { kind: 'leave', id, action: 'maybe' as never }), /Approve or reject/);
    // let the read that follows be later than the request, as it is in an office
    hub.nib.setClock(Date.now() + 5000);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 0);
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM one_leave_plans').get()!.n, 0, 'the plan of a rejected request is dropped');
    // a permission goes the same two steps
    one.perms.push({ id: 500, email: EMAIL.priya, day: today, kind: 'late', minutes: 20, status: 'Pending' });
    assert.deepEqual((await ravi.request('nib.one.day')).day?.approvals.map((a) => a.kind), ['permission']);
    await ravi.request('nib.one.decide', { kind: 'permission', id: 500, action: 'approve' });
    assert.equal(one.perms[0].status, 'Lead approved');
    const o = await owner.request('nib.one.decide', { kind: 'permission', id: 500, action: 'reject', note: 'Third time this month' });
    assert.equal(one.perms[0].status, 'Rejected');
    assert.deepEqual(o.day?.approvals, []);
  } finally { one.close(); }
});

test('a note made by hand for the same days is linked, not doubled; a leave that began yesterday is noted from today; a past one is not', async () => {
  const { hub, owner, priya, ravi, one, live } = await setup(false);
  try {
    const mine = await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(1), to: plus(2) });   // before One was connected
    assert.ok(mine.leave);
    await owner.request('admin.one.set', { settings: one.settings });
    const l = one.add({ email: EMAIL.priya, from_date: plus(1), to_date: plus(2) });
    one.add({ email: EMAIL.ravi, from_date: plus(-1), to_date: plus(1), type: 'Sick' });
    one.add({ email: EMAIL.ravi, from_date: plus(-5), to_date: plus(-4) });
    await hub.nib.oneSync(true);
    assert.deepEqual(live(me(priya)).map((n) => n.id), [mine.leave!.id]);
    assert.deepEqual(hub.store.db.prepare('SELECT one_id, leave_id FROM one_leaves WHERE user_id = ?').all(me(priya)).map((r) => [r.one_id, r.leave_id]), [[l.id, mine.leave!.id]]);
    assert.deepEqual(live(me(ravi)).map((n) => [n.kind, n.from_date, n.to_date]), [['sick', today, plus(1)]]);
  } finally { one.close(); }
});

test('cancelled in One: the note goes; One away or failing changes nothing; changed dates move the note and keep the cover', async () => {
  const { hub, priya, ravi, one, live, notes, lines, user } = await setup();
  try {
    await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: today, to: plus(1), coverId: me(ravi) });
    one.leaves[0].status = 'Approved';
    await hub.nib.oneSync(true);
    const first = live(me(priya))[0];
    assert.equal(first.cover_id, me(ravi));

    // One cannot be read: the note stays, whatever One would have said
    const kept = one.leaves.splice(0, 1)[0];
    one.state.status = 503;
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1);
    one.state.status = 200;
    one.leaves.push(kept);

    // moved by a day in One
    kept.from_date = plus(1); kept.to_date = plus(2);
    await hub.nib.oneSync(true);
    const moved = live(me(priya));
    assert.deepEqual(moved.map((n) => [n.from_date, n.to_date, n.cover_id]), [[plus(1), plus(2), me(ravi)]]);
    assert.notEqual(moved[0].id, first.id);
    assert.equal(notes(me(priya)).length, 2);
    assert.doesNotMatch((await user(ravi, me(priya))).statusText ?? '', /^On leave/, 'not away today any more');

    // cancelled in One (the row is gone)
    one.leaves.length = 0;
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 0);
    assert.equal((await priya.request('nib.me')).leave, null);
    assert.deepEqual(lines(me(priya)).filter((r) => r.startsWith('one-leave')), [], 'One sends the notice of a cancelled leave; Nib adds none');
    await hub.nib.oneSync(true);
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM one_leaves').get()!.n, 0);
  } finally { one.close(); }
});

test('cancelling in Connect goes to One first: withdrawn while pending; an approved leave stays when One refuses; gone in One already, the note goes', async () => {
  const { hub, owner, priya, one, live } = await setup();
  try {
    // pending: withdrawn from Nib, gone in One, nothing noted
    await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(4), to: plus(4) });
    const d = await priya.request('nib.one.cancel', { id: one.leaves[0].id });
    assert.equal(one.leaves.length, 0);
    assert.deepEqual(d.day?.requests, []);
    await assert.rejects(priya.request('nib.one.cancel', { id: 0 }), /Which request/);

    // approved: One lets only the management cancel it
    const l = one.add({ email: EMAIL.priya, from_date: plus(1), to_date: plus(1) });
    await hub.nib.oneSync(true);
    const note = live(me(priya))[0];
    await assert.rejects(priya.request('nib.leave.cancel', { id: note.id }), /Dexterity One: you can only cancel your own requests before the final decision/);
    assert.equal(live(me(priya)).length, 1, 'One still has the leave, so the note stays');
    assert.equal(one.leaves.length, 1);
    // One away: not cancelled anywhere
    one.state.status = 503;
    await assert.rejects(priya.request('nib.leave.cancel', { id: note.id }), /Dexterity One answered 503/);
    assert.equal(live(me(priya)).length, 1);
    one.state.status = 200;
    // the management cancels it from Connect: gone in One, and the note follows on the read
    await owner.request('nib.one.cancel', { id: l.id });
    assert.equal(one.leaves.length, 0);
    assert.equal(live(me(priya)).length, 0);

    // gone in One before the next read: cancelling here just takes the note off
    one.add({ email: EMAIL.priya, from_date: plus(6), to_date: plus(6) });
    await hub.nib.oneSync(true);
    const again = live(me(priya))[0];
    one.leaves.length = 0;
    const m = await priya.request('nib.leave.cancel', { id: again.id });
    assert.equal(m.leave, null);
    assert.equal(live(me(priya)).length, 0);
  } finally { one.close(); }
});

test('someone One does not know keeps Nib’s own leave note; One away when asking makes nothing; a half day and comp-off map across', async () => {
  const { hub, priya, ravi, one, live } = await setup();
  try {
    one.known.delete(EMAIL.ravi);
    const r = await ravi.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(1), to: plus(1) });
    assert.ok(r.leave, 'noted here, as without One');
    assert.equal(one.leaves.length, 0);
    await ravi.request('nib.leave.cancel', { id: r.leave!.id });
    assert.equal(live(me(ravi)).length, 0);

    one.state.status = 503;
    await assert.rejects(priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(1), to: plus(1) }), /Dexterity One answered 503/);
    assert.equal(live(me(priya)).length, 0);
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM one_leave_plans').get()!.n, 0);
    one.state.status = 200;

    await priya.request('nib.leave', { viaOne: true, kind: 'half', from: plus(1), to: plus(1), half: 'pm' });
    await priya.request('nib.leave', { viaOne: true, kind: 'comp', from: plus(3), to: plus(3) });
    assert.deepEqual(one.leaves.map((l) => [l.type, l.half]), [['Casual', 'Second half'], ['Comp-off', '']]);
    for (const l of one.leaves) l.status = 'Approved';
    await hub.nib.oneSync(true);
    assert.deepEqual(live(me(priya)).map((n) => [n.kind, n.half, n.from_date]), [['half', 'pm', plus(1)], ['comp', null, plus(3)]]);
    // dates Nib would refuse are refused before One is asked
    const calls = one.state.calls.length;
    await assert.rejects(priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(-1), to: today }), /starts today or later/);
    await assert.rejects(priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(3), to: plus(3) }), /already have leave on those days/);
    assert.equal(one.state.calls.length, calls);
  } finally { one.close(); }
});

test('two members with one email are matched to nobody; a leave far ahead is noted too', async () => {
  const { hub, owner, priya, ravi, one, live } = await setup();
  try {
    await owner.request('admin.org.setProfile', { userId: me(ravi), email: EMAIL.priya });
    one.add({ email: EMAIL.priya, from_date: plus(1), to_date: plus(1) });
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length + live(me(ravi)).length, 0);
    await owner.request('admin.org.setProfile', { userId: me(ravi), email: EMAIL.ravi });
    one.add({ email: EMAIL.ravi, from_date: plus(200), to_date: plus(201) });
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1);
    assert.deepEqual(live(me(ravi)).map((n) => n.from_date), [plus(200)]);
  } finally { one.close(); }
});

test('the register and a lead’s card carry One’s tasks and time as read; a punch in One counts as in; a stale or failed read shows nothing of One’s', async () => {
  const { hub, priya, ravi, one } = await setup();
  try {
    const tasks = [{ id: 11, name: 'Check ISO-1001', job: 'P-12', done: false, minutes: 200, running: true, assigned_by: 'Ravi' }, { id: 12, name: 'MTO area 4', job: null, done: true, minutes: 50, running: false, assigned_by: null }, { id: 13, name: 'Untouched', job: null, done: false, minutes: 0, running: false, assigned_by: null }];
    one.people[EMAIL.priya] = { first_in: `${today}T09:40:00`, tasks_open: 2, tasks_done: 3, minutes: 250, running: 'Check ISO-1001', tasks };
    await hub.nib.oneSync(true);
    const now = hub.nib.now();
    const reg = hub.nib.register(today, now);
    assert.ok(reg.one?.people);
    assert.deepEqual(reg.one.people.find((p) => p.userId === me(priya)), { userId: me(priya), firstIn: `${today}T09:40:00`, leave: null, site: false, tasksOpen: 2, tasksDone: 3, minutes: 250, running: 'Check ISO-1001',
      tasks: [{ id: 11, name: 'Check ISO-1001', job: 'P-12', done: false, minutes: 200, running: true }, { id: 12, name: 'MTO area 4', job: null, done: true, minutes: 50, running: false }, { id: 13, name: 'Untouched', job: null, done: false, minutes: 0, running: false }] });
    assert.equal(reg.headline.in, 1, 'punched in at One, day not started in Connect');

    // a lead's card: One's line for the people on it
    await priya.request('nib.start', { givers: [me(ravi)], items: [{ giverId: me(ravi), project: 'P-12', activity: 'Isometrics' }] });
    await priya.request('nib.wrap', { items: [] });
    const card = await ravi.request('nib.card', { kind: 'lead', ref: today }) as Extract<NibCard, { kind: 'lead' }>;
    assert.deepEqual(card.lead.one?.people?.map((p) => [p.userId, p.minutes, p.tasks.map((t) => t.name)]), [[me(priya), 250, ['Check ISO-1001', 'MTO area 4', 'Untouched']]]);

    // eleven minutes later with no read in between: not shown as current
    const stale = hub.nib.register(today, now + 11 * 60_000);
    assert.equal(stale.one?.people, undefined);
    assert.match(stale.one?.error ?? '', /not read in the last ten minutes/);
    assert.equal(stale.headline.in, 0);
    // a read that fails says why
    one.state.status = 503;
    await hub.nib.oneSync(true);
    assert.match(hub.nib.register(today, now + 11 * 60_000).one?.error ?? '', /Dexterity One answered 503/);
    // another day's register never borrows today's read
    one.state.status = 200;
    await hub.nib.oneSync(true);
    assert.match(hub.nib.register(plus(-1), hub.nib.now()).one?.error ?? '', /today only/);
  } finally { one.close(); }
});

test('who’s in from One’s attendance: states only; unreachable says so; not connected is silent', async () => {
  const a = await setup(true, false);
  try {
    a.one.people[EMAIL.priya] = { first_in: `${today}T09:40:00` };
    a.one.people[EMAIL.ravi] = { site: true };
    a.one.add({ email: EMAIL.owner, from_date: today, to_date: today });
    const v = await a.priya.request('nib.one.office');
    assert.equal(v.error, null);
    assert.deepEqual(new Map(v.people.map((p) => [p.userId, p.state])), new Map([[me(a.priya), 'in'], [me(a.ravi), 'site'], [me(a.owner), 'leave']]));
    assert.ok(!JSON.stringify(v).includes('09:40'), 'no punch times to the whole office');
    a.one.state.status = 503;
    a.hub.nib.setClock(Date.now() + 3 * 60_000);
    const away = await a.priya.request('nib.one.office');
    assert.deepEqual(away.people, []);
    assert.match(away.error ?? '', /Dexterity One answered 503/);
  } finally { a.one.close(); }
  const b = await setup(false);
  try { assert.deepEqual(await b.priya.request('nib.one.office'), { linked: false, at: null, error: null, people: [] }); } finally { b.one.close(); }
});

test('the Leave note flow’s "Mark me away" asks One too, and a refusal comes back as a line from Nib', async () => {
  const { hub, priya, one, live, lines } = await setup();
  try {
    const u = hub.store.userById(me(priya))!;
    assert.match(hub.nib.leaveFromFlow(u, { kind: 'annual', from: plus(2), to: plus(3), note: 'Wedding' }), /Asked for in Dexterity One/);
    for (let i = 0; i < 50 && !one.leaves.length; i++) await new Promise((r) => setTimeout(r, 40));
    // the flow asks for the day back: the leave ends the workday before it
    assert.deepEqual(one.leaves.map((l) => [l.type, l.from_date, l.to_date, l.reason, l.status]), [['Casual', plus(2), plus(2), 'Wedding', 'Pending']]);
    assert.equal(live(me(priya)).length, 0);
    // sick with no note: One refuses, and the person is told why
    hub.nib.leaveFromFlow(u, { kind: 'sick', from: plus(9), to: plus(9) });
    for (let i = 0; i < 50 && !lines(me(priya)).some((r) => r.startsWith('one-flow-no:')); i++) await new Promise((r) => setTimeout(r, 40));
    assert.equal(lines(me(priya)).filter((r) => r.startsWith('one-flow-no:')).length, 1);
    assert.equal(one.leaves.length, 1);
  } finally { one.close(); }
});

test('the first read of an office that already has leave in One links it without telling anyone; later leave is told as usual', async () => {
  const { hub, owner, priya, ravi, one, live, lines, posts, user } = await setup(true, false);
  try {
    const sp = await owner.request('conv.create', { kind: 'space', name: 'Area 4', members: [me(priya), me(ravi)] });
    // priya's plan would tell ravi (her lead) and the Space; the leave was approved in One long before Connect was linked
    for (let i = 1; i <= 3; i++) one.add({ email: EMAIL.priya, from_date: plus(i * 3), to_date: plus(i * 3) });
    one.add({ email: EMAIL.ravi, from_date: today, to_date: today });
    const before = (hub.store.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n;
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 3, 'noted');
    assert.equal(live(me(ravi)).length, 1);
    assert.match((await user(priya, me(ravi))).statusText ?? '', /^On leave/, 'status and calendar are set');
    assert.equal((hub.store.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n, before, 'not one message: no lead, Space, cover or person hears of old leave');
    assert.deepEqual([posts(me(ravi), 'leave'), posts(me(owner), 'leave'), lines(me(priya)), lines(me(ravi))], [[], [], [], []]);
    // from now on a new approval is news: the lead named when asking is told, once
    await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(20), to: plus(20), leadIds: [me(ravi)], spaceIds: [sp.id] });
    one.leaves.at(-1)!.status = 'Approved';
    await hub.nib.oneSync(true);
    await hub.nib.oneSync(true);
    const made = live(me(priya)).find((n) => n.from_date === plus(20))!;
    assert.deepEqual(posts(me(ravi), 'leave'), [made.id]);
    assert.deepEqual(lines(me(priya)).filter((r) => r.startsWith('one-leave')), [], 'the person hears from One, not twice');
  } finally { one.close(); }
});

test('a hand-made note is linked only for exactly the same days; one that merely overlaps is left alone and survives One cancelling its day', async () => {
  const { hub, owner, priya, ravi, one, live } = await setup(false);
  try {
    // made in Nib before One was linked: five days for priya, one day for ravi
    const wide = (await priya.request('nib.leave', { kind: 'annual', from: plus(3), to: plus(7) })).leave!;
    const exact = (await ravi.request('nib.leave', { kind: 'annual', from: plus(4), to: plus(4) })).leave!;
    await owner.request('admin.one.set', { settings: one.settings });
    await hub.nib.oneSync(true);
    const inside = one.add({ email: EMAIL.priya, from_date: plus(3), to_date: plus(3) });
    const same = one.add({ email: EMAIL.ravi, from_date: plus(4), to_date: plus(4) });
    await hub.nib.oneSync(true);
    const links = () => (hub.store.db.prepare('SELECT one_id, leave_id FROM one_leaves ORDER BY one_id').all() as Array<{ one_id: number; leave_id: string }>).map((r) => [r.one_id, r.leave_id]);
    assert.deepEqual(links(), [[same.id, exact.id]], 'the same days are the same leave; the overlapping one is not linked');
    assert.deepEqual(live(me(priya)).map((n) => n.id), [wide.id], 'and no second note is made over it');
    // One's single day is cancelled: the five-day note is not One's to take off
    one.leaves.splice(one.leaves.indexOf(inside), 1);
    await hub.nib.oneSync(true);
    assert.deepEqual(live(me(priya)).map((n) => [n.id, n.from_date, n.to_date]), [[wide.id, plus(3), plus(7)]]);
    // the linked one does follow One
    one.leaves.splice(one.leaves.indexOf(same), 1);
    await hub.nib.oneSync(true);
    assert.equal(live(me(ravi)).length, 0);
  } finally { one.close(); }
});

test('an office read that cannot be used removes nothing: no leaves list, another day, an unreadable leave, an empty answer', async () => {
  const { hub, priya, ravi, one, live } = await setup();
  try {
    one.add({ email: EMAIL.priya, from_date: plus(1), to_date: plus(2) });
    one.add({ email: EMAIL.ravi, from_date: plus(5), to_date: plus(5) });
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length + live(me(ravi)).length, 2);
    for (const bad of ['empty', 'noleaves', 'wrongday', 'badrow'] as const) {
      one.state.office = bad;
      await hub.nib.oneSync(true);
      assert.equal(live(me(priya)).length + live(me(ravi)).length, 2, `${bad}: the notes stay`);
      assert.equal((hub.store.db.prepare('SELECT COUNT(*) AS n FROM one_leaves').get() as { n: number }).n, 2, `${bad}: and stay linked`);
      const v = await priya.request('nib.one.office');
      assert.match(v.error ?? '', /cannot be used/, bad);
      assert.deepEqual(v.people, []);
    }
    one.state.office = null;
    await hub.nib.oneSync(true);
    assert.equal((await priya.request('nib.one.office')).error, null);
    assert.equal(live(me(priya)).length + live(me(ravi)).length, 2);
  } finally { one.close(); }
});

test('an email two members share names nobody: neither reads the day, asks, cancels nor decides as the other', async () => {
  const { hub, owner, priya, ravi, one, live } = await setup();
  try {
    const pending = one.add({ email: EMAIL.owner, from_date: plus(4), to_date: plus(4), status: 'Lead approved' });
    // ravi's Directory email is set to priya's (a slip, or on purpose)
    await owner.request('admin.org.setProfile', { userId: me(ravi), email: EMAIL.priya.toUpperCase() });
    const seen = one.state.bodies.length;
    for (const c of [ravi, priya]) {
      const d = await c.request('nib.one.day');
      assert.equal(d.day, null);
      assert.match(d.error ?? '', /in the Directory for more than one person/);
      await assert.rejects(c.request('nib.one.permission', { kind: 'late', reason: 'Bus' }), /more than one person/);
      await assert.rejects(c.request('nib.one.leave', { type: 'Casual', from: plus(2), to: plus(2) }), /more than one person/);
      await assert.rejects(c.request('nib.one.decide', { kind: 'leave', id: pending.id, action: 'approve' }), /more than one person/);
      await assert.rejects(c.request('nib.one.cancel', { id: pending.id }), /more than one person/);
      assert.deepEqual((await c.request('nib.one.today')).entries, []);
    }
    assert.deepEqual(one.state.bodies.slice(seen).filter((b) => b.body.email), [], 'One was never asked in that email’s name');
    assert.equal(pending.status, 'Lead approved');
    // leave from either of them is Nib's own note, as for someone with no email at all
    const r = await ravi.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(2), to: plus(2) });
    assert.ok(r.leave && !r.done.includes('one-asked'));
    assert.equal(one.leaves.filter((l) => l.email === EMAIL.priya).length, 0);
    assert.equal(live(me(ravi)).length, 1);
  } finally { one.close(); }
});

test('guests and bots never reach the leave note; an app from before this is told to update, in words it shows as an error', async () => {
  const { hub, priya, one, live } = await setup();
  try {
    const p = priya.session!.me;
    for (const role of ['guest', 'bot'] as const) {
      await assert.rejects(hub.nib.leaveAsk({ ...p, role }, { kind: 'annual', from: plus(1), to: plus(1), viaOne: true }), /members of the office/);
      await assert.rejects(hub.nib.leaveCancelAsk({ ...p, role }, { id: 'x' }), /members of the office/);
    }
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM nib_leave').get()!.n, 0);
    // an older desktop app: it would show "Done. Enjoy the time off" for a request that is only pending, and cannot send a reason
    await assert.rejects(priya.request('nib.leave', { kind: 'annual', from: plus(1), to: plus(1) }), /Leave is asked for in Dexterity One now\. Update Dexterity Connect/);
    assert.equal(one.leaves.length, 0, 'nothing was asked in One');
    assert.equal(live(me(priya)).length, 0);
    assert.equal((await priya.request('nib.me')).one?.bridge, true, 'the new app is told One takes leave');
  } finally { one.close(); }
});

test('approving from Connect follows One’s switch: off, nobody decides here and nothing is sent; who acted goes to One’s audit', async () => {
  const { hub, owner, priya, ravi, one } = await setup();
  try {
    await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(2), to: plus(2), reason: 'Family' });
    assert.equal(one.state.bodies.findLast((b) => b.path === 'leave/apply')!.body.actor, 'Priya (dex\\priya)');
    one.state.decide = false;
    const d = await ravi.request('nib.one.day');
    assert.equal(d.day?.decide, false, 'the app shows no Approve or Reject');
    assert.equal(d.day?.approvals.length, 1, 'still shown, to be decided in One');
    // the hub may still think the switch is on (read ten minutes ago): One refuses, in its own words
    await assert.rejects(ravi.request('nib.one.decide', { kind: 'leave', id: one.leaves[0].id, action: 'approve' }), /switched off in Dexterity One/);
    assert.equal(one.leaves[0].status, 'Pending');
    // her own pending request is hers to withdraw whatever the switch says
    await priya.request('nib.one.cancel', { id: one.leaves[0].id });
    assert.equal(one.leaves.length, 0, 'withdrawn in One');
    // once the hub has learnt the switch is off, it does not even ask
    const again = one.add({ email: EMAIL.priya, from_date: plus(6), to_date: plus(6), status: 'Pending' });
    hub.nib.setClock(Date.now() + 11 * 60_000);
    const sent = one.state.bodies.filter((b) => b.path === 'leave/decide').length;
    await assert.rejects(owner.request('nib.one.decide', { kind: 'leave', id: again.id, action: 'approve' }), /switched off in Dexterity One/);
    assert.equal(one.state.bodies.filter((b) => b.path === 'leave/decide').length, sent);
    assert.equal(again.status, 'Pending');
  } finally { hub.nib.setClock(null); one.close(); }
});

test('the day sheet starts from One’s tasks: what was finished or worked on today is on it, kept in step, never sent back, and stays off once taken off', async () => {
  const { hub, priya, ravi, one } = await setup();
  try {
    const t = (id: number, name: string, x: Record<string, unknown> = {}) => ({ id, name, job: null, done: false, minutes: 0, running: false, assigned_by: null, ...x });
    one.people[EMAIL.priya] = { tasks: [t(11, 'Check ISO-1001', { job: 'P-12', minutes: 40, running: true, assigned_by: 'Ravi' }), t(12, 'MTO area 4', { done: true }), t(13, 'Not started')] };
    await hub.nib.oneSync(true);
    let m = await priya.request('nib.me');
    const rows = () => m.items.map((x) => [x.activity, x.project ?? null, x.status, x.source, x.oneTask, x.giverId ?? null]);
    assert.deepEqual(rows(), [['Check ISO-1001', 'P-12', 'going', 'one', 11, me(ravi)], ['MTO area 4', null, 'done', 'one', 12, null]], 'an open task nobody touched today is not put on the sheet');
    await hub.nib.oneSync(true);
    assert.equal((await priya.request('nib.me')).items.length, 2, 'reading again adds nothing');
    assert.deepEqual((await ravi.request('nib.me')).items, [], 'only her own');
    // finished in One, and another started: the sheet follows
    one.people[EMAIL.priya] = { tasks: [t(11, 'Check ISO-1001', { job: 'P-12', minutes: 90, done: true, assigned_by: 'Ravi' }), t(12, 'MTO area 4', { done: true }), t(13, 'Not started', { minutes: 5 })] };
    await hub.nib.oneSync(true);
    m = await priya.request('nib.me');
    assert.deepEqual(m.items.map((x) => [x.activity, x.status]), [['Check ISO-1001', 'done'], ['MTO area 4', 'done'], ['Not started', 'going']]);
    // she takes one off her sheet, and adds other work by hand
    m = await priya.request('nib.item.delete', { id: m.items.find((x) => x.oneTask === 12)!.id });
    m = await priya.request('nib.item.save', { giverId: me(ravi), activity: 'Site visit, rack 3' });
    await hub.nib.oneSync(true);
    m = await priya.request('nib.me');
    assert.deepEqual(m.items.map((x) => [x.activity, x.source]).sort(), [['Check ISO-1001', 'one'], ['Not started', 'one'], ['Site visit, rack 3', 'words']], 'what she took off stays off');
    // the time entry is taken back in One: the task leaves the sheet; her own line never does
    one.people[EMAIL.priya] = { tasks: [t(11, 'Check ISO-1001', { job: 'P-12', minutes: 90, done: true, assigned_by: 'Ravi' }), t(13, 'Not started')] };
    await hub.nib.oneSync(true);
    m = await priya.request('nib.me');
    assert.deepEqual(m.items.map((x) => x.activity).sort(), ['Check ISO-1001', 'Site visit, rack 3']);
    // sent: only her own line goes to One's daily log (the task is One's already), and the sheet is frozen
    const sheet = (hub.nib as unknown as { oneSheet(u: string, d: string): { email: string; lines: Array<{ task: string }> } | null });
    await priya.request('nib.wrap', { date: today });
    assert.deepEqual(sheet.oneSheet(me(priya), today)?.lines.map((l) => l.task), ['Site visit, rack 3']);
    one.people[EMAIL.priya] = { tasks: [t(14, 'After the sheet went', { minutes: 10 })] };
    await hub.nib.oneSync(true);
    assert.deepEqual((await priya.request('nib.me')).items.map((x) => x.activity).sort(), ['Check ISO-1001', 'Site visit, rack 3'], 'a sent sheet is not changed');
  } finally { one.close(); }
});
