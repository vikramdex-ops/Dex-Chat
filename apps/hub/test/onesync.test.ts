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
/** One's employee numbers. */
const UID: Record<string, number> = { [EMAIL.priya]: 11, [EMAIL.ravi]: 12, [EMAIL.owner]: 13 };

/**
 * One, as far as the bridge sees it: everything by a linked employee number, a link made by an email that names one employee
 * or by signing in, a leave row deleted when cancelled (with a record that it was). ravi leads priya; owner is the final approver ("PE").
 */
async function fakeOne() {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-one-'));
  const cert = loadOrCreateCertificate(certDir, 'one.office.test');
  const leaves: Leave[] = [];
  const perms: Perm[] = [];
  const staff: Array<{ id: number; email: string; password: string; temp?: boolean }> = Object.entries(UID).map(([email, id]) => ({ id, email, password: `pw-${id}` }));
  const known = new Set(Object.values(EMAIL));
  const links = new Set<number>();
  const gone = new Set<number>();
  const refs = new Map<string, number>();
  const written: Array<{ by: 'uid' | 'email'; who: number | string }> = [];
  const people: Record<string, Record<string, unknown>> = {};
  // `old`: a One from before the bridge. `office`: a broken office answer. `id`: One's own name for itself
  const state = { status: 200, calls: [] as string[], bodies: [] as Array<{ path: string; body: Record<string, unknown> }>, old: false, id: 'a1b2c3d4e5f60718', punched: true, swallow: false, applyNo: '', slow: 0, norefs: false, bare: false, notLinked: 0,
    // `drop`: a request is made and the connection is cut before the answer. `refTaken`: a repeated request name is answered 409
    drop: false, refTaken: false,
    office: null as null | 'noleaves' | 'wrongday' | 'badrow' | 'empty' | 'nopeople' | 'badgone' | 'otherone' | 'nogone' };
  let next = 100;
  const lead = (email: string) => email === EMAIL.ravi;
  const pe = (email: string) => email === EMAIL.owner;
  const uidOf = (email: string) => staff.find((s) => s.email === email)?.id ?? 0;
  const srv = https.createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const body = JSON.parse(b || '{}') as Record<string, unknown>;
      const send = (st: number, x: unknown) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
      state.calls.push(req.url ?? '');
      const p = (req.url ?? '').replace('/api/connect/', '');
      state.bodies.push({ path: p, body });
      if (state.status === 0) return;   // never answers
      if (state.status !== 200) return send(state.status, state.bare ? {} : { error: 'away' });
      // a path this One does not have is answered as any stranger is, whatever the token (as the real server does)
      const paths = state.old ? ['dlog/read', 'dlog/write'] : ['dlog/read', 'dlog/write', 'hello', 'link/find', 'link/verify', 'link/drop', 'person/read', 'office/read', 'leave/apply', 'permission/apply', 'leave/decide', 'permission/decide', 'leave/cancel'];
      if (!paths.includes(p)) return send(401, { error: 'login required' });
      if (req.headers.authorization !== 'Bearer dxo_testtoken_0123456789abcdef') return send(401, { error: 'the token from Dexterity One is missing or was withdrawn' });
      if (p === 'hello') return send(200, { bridge: 3, office: state.id, perm_max_min: 60, ...(state.norefs ? {} : { refs: true }) });
      if (p === 'link/find' || p === 'link/verify') {
        const hits = staff.filter((s) => s.email === String(body.email ?? '').trim().toLowerCase() && known.has(s.email));
        if (p === 'link/find') {
          if (hits.length !== 1) return send(200, { id: null, why: hits.length ? 'many' : 'none' });
        } else {
          if (hits.length !== 1 || String(body.password ?? '').trim() !== hits[0].password) return send(401, { error: 'wrong email or password' });
          if (hits[0].temp) return send(403, { error: 'sign in to Dexterity One once and choose your own password, then link here' });
        }
        links.add(hits[0].id);
        return send(200, { id: hits[0].id, name: hits[0].email.split('@')[0] });
      }
      if (p === 'dlog/write') {
        if (state.notLinked && body.uid === state.notLinked) return send(403, { error: 'this person is not linked from Connect' });
        // an older One knows people by email only; this One takes the linked number (and, from older hubs, an email)
        const e = String(body.email ?? '').toLowerCase();
        const byUid = !state.old && typeof body.uid === 'number' && links.has(body.uid);
        if (!byUid && !known.has(e)) return send(404, { error: 'no active person in Dexterity One has that email' });
        written.push({ by: byUid ? 'uid' : 'email', who: byUid ? body.uid as number : e });
        return send(200, { results: (body.entries as Array<{ ref: string }>).map((x, i) => ({ ref: x.ref, id: 500 + i, status: 'created' })) });
      }
      if (p === 'dlog/read' && body.uid === undefined) {
        const e = String(body.email ?? '').toLowerCase();
        return known.has(e) ? send(200, { entries: [] }) : send(404, { error: 'no active person in Dexterity One has that email' });
      }
      if (p === 'office/read') {
        const asked = Array.isArray(body.linked) ? body.linked as number[] : [];
        const shown = leaves.filter((l) => l.to_date >= String(body.day) && links.has(uidOf(l.email)) && known.has(l.email)).map(({ reason: _r, email, ...l }) => ({ ...l, uid: uidOf(email) }));
        const who = staff.filter((s) => links.has(s.id) && known.has(s.email)).map((s) => ({ uid: s.id, first_in: null, last_out: null, flags: [], leave: leaves.some((l) => l.email === s.email && l.status === 'Approved' && l.from_date <= today && l.to_date >= today) ? 'day' : null, site: false, tasks_open: 0, tasks_done: 0, minutes: 0, running: null, tasks: [], ...(people[s.email] ?? {}) }));
        const base = { day: body.day, at: 'now', office: state.id, working: true, people: who, leaves: shown, gone: asked.filter((x) => gone.has(x)) };
        if (state.office === 'empty') return send(200, {});
        if (state.office === 'noleaves') return send(200, { ...base, leaves: undefined });
        if (state.office === 'nogone') return send(200, { ...base, gone: undefined });
        if (state.office === 'wrongday') return send(200, { ...base, day: '2020-01-01' });
        if (state.office === 'badrow') return send(200, { ...base, leaves: [...shown.slice(1), { id: 'x', uid: 11 }] });
        if (state.office === 'nopeople') return send(200, { ...base, people: [], leaves: [], gone: asked });
        if (state.office === 'badgone') return send(200, { ...base, leaves: [], gone: [...asked, 424242] });
        if (state.office === 'otherone') return send(200, { ...base, office: 'ffffffffffffffff', leaves: [], gone: asked });
        return send(200, base);
      }
      const me_ = staff.find((s) => s.id === body.uid && known.has(s.email));
      if (typeof body.uid !== 'number') return send(400, { error: 'which person? (the linked employee number)' });
      if (!me_ || !links.has(me_.id)) return send(403, { error: 'this person is not linked from Connect' });
      const email = me_.email;
      if (p === 'link/drop') { links.delete(me_.id); return send(200, { ok: true }); }
      if (p === 'dlog/read') return send(200, { entries: [] });
      if (p === 'person/read') {
        const wait = [
          ...leaves.filter((l) => l.email !== email && ((l.status === 'Pending' && lead(email)) || ((l.status === 'Pending' || l.status === 'Lead approved') && pe(email))))
            .map((l) => ({ kind: 'leave', id: l.id, who: l.email.split('@')[0], uid: uidOf(l.email), status: l.status, title: `${l.type} leave`, from: l.from_date, to: l.to_date, days: 1, reason: l.reason })),
          ...perms.filter((x) => x.email !== email && ((x.status === 'Pending' && lead(email)) || ((x.status === 'Pending' || x.status === 'Lead approved') && pe(email))))
            .map((x) => ({ kind: 'permission', id: x.id, who: x.email.split('@')[0], uid: uidOf(x.email), status: x.status, title: `Late arrival, ${x.minutes} min`, from: x.day, to: x.day, days: null, reason: 'Bus' })),
        ];
        return send(200, { day: body.day, uid: me_.id, working: true, on_leave: false, attendance: null, perms_left: 3, leave_types: ['Casual', 'Sick', 'Comp-off'], tasks: [], timer: null, perm_max_min: 60,
          leaves: leaves.filter((l) => l.email === email), permissions: perms.filter((x) => x.email === email), approvals: wait });
      }
      if (p === 'leave/apply') {
        const ref = String(body.ref ?? '');
        if (ref && state.refTaken) return send(409, { error: 'that request name was used by someone else' });
        if (ref && refs.has(ref)) return send(200, { id: refs.get(ref) });
        if (state.applyNo) return send(400, { error: state.applyNo });
        if (body.type === 'Sick' && !body.reason) return send(400, { error: 'a reason is required for sick leave' });
        if (leaves.some((l) => l.email === email && l.status !== 'Rejected' && l.from_date <= String(body.to_date) && l.to_date >= String(body.from_date))) return send(400, { error: 'you already have leave on some of these dates' });
        const l: Leave = { id: next++, email, type: String(body.type), from_date: String(body.from_date), to_date: String(body.to_date), half: String(body.half ?? ''), status: 'Pending', reason: String(body.reason ?? '') };
        leaves.push(l);
        if (ref) refs.set(ref, l.id);
        if (state.drop) { req.socket.destroy(); return; }   // made, and the connection is lost before the answer
        if (state.swallow) return;   // made, and the answer never comes
        if (state.slow) { setTimeout(() => send(200, { id: l.id }), state.slow); return; }
        return send(200, { id: l.id });
      }
      if (p === 'permission/apply') {
        // as One does with `refs`: a repeated request name is answered with the request it made
        const ref = String(body.ref ?? '');
        if (ref && refs.has(ref)) return send(200, { id: refs.get(ref) });
        if (state.applyNo) return send(400, { error: state.applyNo });
        if (perms.some((x) => x.email === email && x.day === body.day && x.kind === body.kind && x.status !== 'Rejected')) return send(400, { error: 'you already asked for this' });
        // as One does: a late arrival's minutes come from the punch when there is one, otherwise from what was sent; 1 to 60 or refused
        const mins = body.kind === 'late' && state.punched ? 18 : Number(body.minutes ?? 0);
        if (!(mins >= 1 && mins <= 60)) return send(400, { error: 'a permission covers 1 to 60 minutes' + (mins > 60 ? ': this day is counted as loss of pay' : '') });
        const x: Perm = { id: next++, email, day: String(body.day), kind: String(body.kind), minutes: mins, status: 'Pending' };
        perms.push(x);
        if (ref) refs.set(ref, x.id);
        if (state.swallow) return;   // made, and the answer never comes
        return send(200, { id: x.id, left: 2 });
      }
      if (p === 'leave/cancel') {
        const i = leaves.findIndex((l) => l.id === body.id);
        if (i < 0) return send(404, { error: 'not found' });
        const l = leaves[i];
        if (!(pe(email) || (l.email === email && (l.status === 'Pending' || l.status === 'Lead approved')))) return send(403, { error: 'you can only cancel your own requests before the final decision' });
        leaves.splice(i, 1); gone.add(l.id);
        return send(200, { ok: true });
      }
      if (p === 'leave/decide' || p === 'permission/decide') {
        const r = (p === 'leave/decide' ? leaves : perms).find((x) => x.id === body.id) as Leave | Perm | undefined;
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
  /** Cancelled in One itself: the row is deleted, and One keeps the record that it was. */
  const cancel = (l: Leave) => { leaves.splice(leaves.indexOf(l), 1); gone.add(l.id); };
  return { leaves, perms, people, known, staff, links, gone, refs, written, state, settings, close, add, cancel, nextId: () => next++ };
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

test('One’s office read is used whole or not at all: another day, another office, a missing list, a leave or a "taken off" that cannot be right is refused', () => {
  const ID = 'a1b2c3d4e5f60718';
  const ok = { day: today, office: ID, gone: [9],
    people: [{ uid: 4, first_in: `${today}T09:31:00`, leave: 'First half', site: true, tasks_open: 3, tasks_done: 1, minutes: 95.4, running: 'ISO',
      tasks: [{ id: 4, name: 'ISO', job: 'P-12', done: false, minutes: 95, running: true, assigned_by: 'Ravi' }, { name: 'no id' }, { id: 5 }] }],
    leaves: [{ id: 1, uid: 4, type: 'Casual', from_date: today, to_date: today, half: 'Second half', status: 'Approved' }] };
  const o = oneOfficeFrom(ok, today, 7, [9, 10]);
  assert.deepEqual(o.people, [{ uid: 4, firstIn: `${today}T09:31:00`, leave: 'half', site: true, tasksOpen: 3, tasksDone: 1, minutes: 95, running: 'ISO',
    tasks: [{ id: 4, name: 'ISO', job: 'P-12', done: false, minutes: 95, running: true, assignedBy: 'Ravi' }] }]);
  assert.deepEqual(o.leaves, [{ id: 1, uid: 4, type: 'Casual', from: today, to: today, half: 'pm', status: 'Approved' }]);
  assert.deepEqual([o.gone, o.office], [[9], ID]);
  const leave = ok.leaves[0];
  const person = ok.people[0];
  for (const bad of [null, 4, {}, [], { people: 'x', leaves: {} }, { ...ok, day: plus(1) }, { ...ok, day: undefined }, { ...ok, leaves: undefined }, { ...ok, people: undefined }, { ...ok, leaves: {} },
    { ...ok, office: undefined }, { ...ok, office: 'not hex' }, { ...ok, gone: undefined }, { ...ok, gone: [77] }, { ...ok, gone: [9, 9] }, { ...ok, gone: ['9x'] }, { ...ok, gone: [0] },
    { ...ok, people: [person, { first_in: 'x' }] }, { ...ok, people: [person, { email: 'a@x.com' }] }, { ...ok, people: [person, person] }, { ...ok, people: [person, 'x'] },
    { ...ok, leaves: [leave, { ...leave, id: 0 }] }, { ...ok, leaves: [{ ...leave, from_date: 'soon' }] }, { ...ok, leaves: [{ ...leave, status: undefined }] }, { ...ok, leaves: [{ ...leave, uid: undefined, email: 'a@x.com' }] },
    { ...ok, leaves: [{ ...leave, from_date: plus(2) }] }, { ...ok, leaves: [leave, leave] }, { ...ok, leaves: [leave, 'x'] }]) {
    assert.throws(() => oneOfficeFrom(bad, today, 1, [9, 10]), /cannot be used/, JSON.stringify(bad)?.slice(0, 80));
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

    // the leave is simply not in One's answer, and One does not say it was taken off: that proves nothing, the note stays
    one.leaves.length = 0;
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1, 'absence is not a cancellation');
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM one_leaves').get()!.n, 1, 'and it stays linked');
    // cancelled in One: One names that very leave as taken off
    one.gone.add(kept.id);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 0);
    assert.equal((await priya.request('nib.me')).leave, null);
    assert.deepEqual(lines(me(priya)).filter((r) => r.startsWith('one-leave')), [], 'One sends the notice of a cancelled leave; Nib adds none');
    await hub.nib.oneSync(true);
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM one_leaves').get()!.n, 0);
    // reversible: One shows the leave as approved again (taken off by mistake, a restore): the note is back, with the cover chosen
    one.gone.delete(kept.id); one.leaves.push(kept);
    await hub.nib.oneSync(true);
    assert.deepEqual(live(me(priya)).map((n) => [n.from_date, n.to_date, n.cover_id]), [[plus(1), plus(2), me(ravi)]]);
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

test('leave always works: not linked to One, or One away, it is noted in Connect and says so; a half day and comp-off map across', async () => {
  const { hub, owner, priya, ravi, one, live } = await setup(false);
  try {
    // ravi has no employee in One: no link, so his leave is Nib's own note, and the answer says why
    one.known.delete(EMAIL.ravi);
    await owner.request('admin.one.set', { settings: one.settings });
    await hub.nib.oneSync(true);
    const r = await ravi.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(1), to: plus(1) });
    assert.ok(r.leave, 'noted here, as without One');
    assert.ok(r.done.includes('one-unlinked') && !r.done.includes('one-asked'));
    assert.equal(one.leaves.length, 0);
    await ravi.request('nib.leave.cancel', { id: r.leave!.id });
    assert.equal(live(me(ravi)).length, 0);

    // One does not answer: the person is away all the same, so it is noted here, truthfully, and nothing waits for One
    for (const status of [503, 500, 401]) {
      one.state.status = status;
      hub.nib.setClock(hub.nib.now() + 11 * 60_000);   // what One offers is asked afresh
      const a = await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(1), to: plus(1) });
      assert.ok(a.leave && a.done.includes('one-away'), `${status}: noted in Connect, and the answer says One was away`);
      assert.doesNotMatch(a.done.join(' '), /token/);
      assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM one_leave_plans').get()!.n, 0);
      one.state.status = 200;
      await priya.request('nib.leave.cancel', { id: a.leave!.id });
    }
    hub.nib.setClock(null);
    assert.equal(live(me(priya)).length, 0);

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
  } finally { hub.nib.setClock(null); one.close(); }
});

test('a leave far ahead is noted too', async () => {
  const { hub, ravi, one, live } = await setup();
  try {
    one.add({ email: EMAIL.ravi, from_date: plus(200), to_date: plus(201) });
    await hub.nib.oneSync(true);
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
    one.cancel(inside);
    await hub.nib.oneSync(true);
    assert.deepEqual(live(me(priya)).map((n) => [n.id, n.from_date, n.to_date]), [[wide.id, plus(3), plus(7)]]);
    // the linked one does follow One
    one.cancel(same);
    await hub.nib.oneSync(true);
    assert.equal(live(me(ravi)).length, 0);
  } finally { one.close(); }
});

test('an office read that cannot be used removes nothing: missing lists, another day, an unreadable leave, an empty answer, nobody in it, a made-up "taken off", another server', async () => {
  const { hub, priya, ravi, one, live } = await setup();
  try {
    one.add({ email: EMAIL.priya, from_date: plus(1), to_date: plus(2) });
    one.add({ email: EMAIL.ravi, from_date: plus(5), to_date: plus(5) });
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length + live(me(ravi)).length, 2);
    for (const bad of ['empty', 'noleaves', 'nogone', 'wrongday', 'badrow', 'nopeople', 'badgone', 'otherone'] as const) {
      one.state.office = bad;
      await hub.nib.oneSync(true);
      assert.equal(live(me(priya)).length + live(me(ravi)).length, 2, `${bad}: the notes stay`);
      assert.equal((hub.store.db.prepare('SELECT COUNT(*) AS n FROM one_leaves').get() as { n: number }).n, 2, `${bad}: and stay linked`);
      const v = await priya.request('nib.one.office');
      assert.match(v.error ?? '', bad === 'otherone' ? /another server|not the Dexterity One/ : /cannot be used/, bad);
      assert.deepEqual(v.people, []);
      hub.nib.setClock(hub.nib.now() + 11 * 60_000);   // what One offers is asked afresh
    }
    one.state.office = null;
    // One not answering at all, failing, or refusing the token: no change either
    for (const status of [0, 500, 503, 401, 403]) {
      one.state.status = status;
      hub.nib.setClock(hub.nib.now() + 11 * 60_000);
      await hub.nib.oneSync(true);
      assert.equal(live(me(priya)).length + live(me(ravi)).length, 2, `${status}: the notes stay`);
      assert.ok((await priya.request('nib.one.office')).error, `${status}: and the app is told One could not be read`);
    }
    one.state.status = 200;
    hub.nib.setClock(hub.nib.now() + 11 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal((await priya.request('nib.one.office')).error, null);
    assert.equal(live(me(priya)).length + live(me(ravi)).length, 2);
  } finally { hub.nib.setClock(null); one.close(); }
});

const linkRows = (hub: { store: { db: { prepare(q: string): { all(): unknown[] } } } }) => (hub.store.db.prepare('SELECT user_id, one_id, how, baselined FROM one_links ORDER BY one_id').all() as Array<{ user_id: string; one_id: number; how: string; baselined: number }>).map((r) => ({ ...r }));

test('an email two members share links nobody: neither sees or does anything of anyone’s, each links by signing in to One, and One alone checks the password', async () => {
  const { hub, owner, priya, ravi, one, live } = await setup(false);
  try {
    // before One is connected, ravi's Directory email is the same as priya's (a slip, or on purpose)
    await owner.request('admin.org.setProfile', { userId: me(ravi), email: EMAIL.priya.toUpperCase() });
    const pending = one.add({ email: EMAIL.owner, from_date: plus(4), to_date: plus(4), status: 'Lead approved' });
    one.add({ email: EMAIL.priya, from_date: plus(2), to_date: plus(2) });
    await owner.request('admin.one.set', { settings: one.settings });
    await hub.nib.oneSync(true);
    assert.deepEqual(linkRows(hub).map((r) => r.user_id), [me(owner)], 'only the owner, whose email names one person in each app');
    for (const c of [ravi, priya]) {
      assert.deepEqual(await c.request('nib.one.day'), { linked: true, day: null, error: null, needLink: true });
      assert.equal((await c.request('nib.me')).one?.mine, false);
      await assert.rejects(c.request('nib.one.permission', { kind: 'late', reason: 'Bus' }), /Link your Dexterity One account/);
      await assert.rejects(c.request('nib.one.leave', { type: 'Casual', from: plus(2), to: plus(2) }), /Link your Dexterity One account/);
      await assert.rejects(c.request('nib.one.decide', { kind: 'leave', id: pending.id, action: 'approve' }), /Link your Dexterity One account/);
      await assert.rejects(c.request('nib.one.cancel', { id: pending.id }), /Link your Dexterity One account/);
      assert.deepEqual((await c.request('nib.one.today')).entries, []);
    }
    assert.deepEqual(one.state.bodies.filter((b) => b.body.uid === UID[EMAIL.priya] || b.body.uid === UID[EMAIL.ravi]), [], 'One was never asked as either of them');
    assert.equal(live(me(priya)).length + live(me(ravi)).length, 0, 'priya’s leave in One is nobody’s here yet');
    assert.equal(pending.status, 'Lead approved');
    // leave still works for them: Nib's own note, and the answer says it is in Connect only
    const r = await ravi.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(9), to: plus(9) });
    assert.ok(r.leave && r.done.includes('one-unlinked'));

    // each links once by signing in to One. A wrong password is One's to refuse; nothing is linked
    await assert.rejects(priya.request('nib.one.signin', { email: EMAIL.priya, password: 'nope' }), /Dexterity One: wrong email or password/);
    await assert.rejects(priya.request('nib.one.signin', { email: 'priya', password: '' }), /Give your Dexterity One email and password/);
    assert.equal(linkRows(hub).length, 1);
    const a = await priya.request('nib.one.signin', { email: ` ${EMAIL.priya.toUpperCase()} `, password: 'pw-11' });
    assert.ok(a.day && !a.needLink, 'linked, and her day is read at once');
    assert.deepEqual(linkRows(hub).find((x) => x.user_id === me(priya)), { user_id: me(priya), one_id: 11, how: 'sign-in', baselined: 1 });
    assert.equal((await priya.request('nib.me')).one?.mine, true);
    assert.deepEqual(live(me(priya)).map((n) => n.from_date), [plus(2)], 'her leave in One is hers now');
    // ravi cannot take her account, with her password or not: one One employee, one person in Connect
    await assert.rejects(ravi.request('nib.one.signin', { email: EMAIL.priya, password: 'pw-11' }), /already linked to another person in Connect/);
    await ravi.request('nib.one.signin', { email: EMAIL.ravi, password: 'pw-12' });
    assert.deepEqual(linkRows(hub).map((x) => [x.user_id, x.one_id]), [[me(priya), 11], [me(ravi), 12], [me(owner), 13]]);
    // the password went to One to be checked and is nowhere on the hub
    const dump = JSON.stringify(hub.store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => hub.store.db.prepare(`SELECT * FROM "${(t as { name: string }).name}"`).all()), (_k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Uint8Array ? '' : v));
    assert.ok(!dump.includes('pw-11') && !dump.includes('pw-12'), 'no table holds a One password');
    assert.equal(one.state.bodies.filter((b) => b.path !== 'link/verify' && JSON.stringify(b.body).includes('pw-1')).length, 0, 'and it is sent on the sign-in call only');
  } finally { one.close(); }
});

test('one email, two employees in One: no link by email; a temporary One password is changed in One first', async () => {
  const { hub, owner, priya, one } = await setup(false);
  try {
    one.staff.push({ id: 21, email: EMAIL.priya, password: 'pw-21' });
    await owner.request('admin.one.set', { settings: one.settings });
    await hub.nib.oneSync(true);
    assert.ok(!linkRows(hub).some((x) => x.user_id === me(priya)), 'two employees share her email in One: not linked');
    assert.equal((await priya.request('nib.one.day')).needLink, true);
    // asked once, then not again for an hour (and never as someone else)
    const finds = () => one.state.bodies.filter((b) => b.path === 'link/find' && b.body.email === EMAIL.priya).length;
    const n = finds();
    await hub.nib.oneSync(true); await priya.request('nib.one.day');
    assert.equal(finds(), n);
    one.staff.pop();
    // One still has her on a temporary password: its forced change stands, done in One, not from here
    one.staff.find((s) => s.id === 11)!.temp = true;
    await assert.rejects(priya.request('nib.one.signin', { email: EMAIL.priya, password: 'pw-11' }), /sign in to Dexterity One once and choose your own password/);
    assert.ok(!linkRows(hub).some((x) => x.user_id === me(priya)));
    one.staff.find((s) => s.id === 11)!.temp = false;
    // an hour on, the email (now naming one employee) links her without anything from her
    hub.nib.setClock(Date.now() + 61 * 60_000);
    assert.ok((await priya.request('nib.one.day')).day);
    assert.equal(linkRows(hub).find((x) => x.user_id === me(priya))?.how, 'email');
  } finally { hub.nib.setClock(null); one.close(); }
});

test('a link stays where it was made: a changed Directory email moves nothing, and nobody inherits a link by taking an email', async () => {
  const { hub, owner, priya, ravi, one, live } = await setup();
  try {
    const before = linkRows(hub);
    assert.deepEqual(before.map((x) => [x.user_id, x.one_id, x.how]), [[me(priya), 11, 'email'], [me(ravi), 12, 'email'], [me(owner), 13, 'email']]);
    // priya's Directory email is changed to ravi's, then to one nobody in One has; ravi's is emptied
    for (const [u, email] of [[priya, EMAIL.ravi], [priya, 'someone.else@dexterity.example'], [ravi, '']] as const) {
      await owner.request('admin.org.setProfile', { userId: me(u), email });
      hub.nib.setClock(hub.nib.now() + 61 * 60_000);
      await hub.nib.oneSync(true);
      assert.deepEqual(linkRows(hub), before, `after ${email || 'no email'}: every link as it was`);
    }
    hub.nib.setClock(null);
    one.add({ email: EMAIL.priya, from_date: plus(3), to_date: plus(3) });
    await hub.nib.oneSync(true);
    assert.deepEqual(live(me(priya)).map((n) => n.from_date), [plus(3)], 'One’s priya is still Connect’s priya');
    await priya.request('nib.one.permission', { kind: 'late', reason: 'Bus' });
    assert.equal(one.state.bodies.findLast((b) => b.path === 'permission/apply')!.body.uid, 11);
    assert.equal(live(me(ravi)).length, 0);
  } finally { hub.nib.setClock(null); one.close(); }
});

test('relinking to another One account: the old account’s leave is let go (notes stay), the new one starts from a silent baseline; One losing its links asks for the link again', async () => {
  const { hub, priya, ravi, one, live, posts, lines } = await setup();
  try {
    const old = one.add({ email: EMAIL.priya, from_date: plus(3), to_date: plus(3) });
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1);
    // she was linked to the wrong account (or HR made her a new one): she signs in to the right one
    one.staff.push({ id: 31, email: 'priya.k@dexterity.example', password: 'pw-31' });
    one.known.add('priya.k@dexterity.example');
    one.add({ email: 'priya.k@dexterity.example', from_date: plus(8), to_date: plus(8) });
    const told = [posts(me(ravi), 'leave').length, lines(me(priya)).length];
    await priya.request('nib.one.signin', { email: 'priya.k@dexterity.example', password: 'pw-31' });
    assert.deepEqual(linkRows(hub).find((x) => x.user_id === me(priya)), { user_id: me(priya), one_id: 31, how: 'sign-in', baselined: 1 });
    assert.ok(one.state.bodies.some((b) => b.path === 'link/drop' && b.body.uid === 11), 'One is told the old link is over');
    assert.deepEqual(live(me(priya)).map((n) => n.from_date).sort(), [plus(3), plus(8)].sort(), 'the old note stays, the new account’s leave is noted');
    assert.deepEqual((hub.store.db.prepare('SELECT one_id FROM one_leaves WHERE user_id = ?').all(me(priya)) as Array<{ one_id: number }>).map((x) => x.one_id), [one.leaves.at(-1)!.id], 'only the new account’s leave follows One');
    assert.deepEqual([posts(me(ravi), 'leave').length, lines(me(priya)).length], told, 'the baseline of the new link tells nobody');
    // the old account's leave is cancelled in One: it is no longer hers, so her note stays
    one.cancel(old);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 2);
    // signing in again to the same account changes nothing and tells nobody
    await priya.request('nib.one.signin', { email: 'priya.k@dexterity.example', password: 'pw-31' });
    await hub.nib.oneSync(true);
    assert.deepEqual([posts(me(ravi), 'leave').length, lines(me(priya)).length, live(me(priya)).length], [...told, 2]);

    // One lost its links (restored from before): it refuses the number, the hub drops its link and asks her to link again
    one.links.delete(31);
    hub.nib.setClock(Date.now() + 60_000);   // past the shared reading
    assert.deepEqual(await priya.request('nib.one.day'), { linked: true, day: null, error: null, needLink: true });
    assert.ok(!linkRows(hub).some((x) => x.user_id === me(priya)));
    assert.equal(live(me(priya)).length, 2, 'and no note is touched');
  } finally { hub.nib.setClock(null); one.close(); }
});

test('too many cancellations in one answer are held: nothing changes, an administrator is told once, and lets them through or One shows the leave again', async () => {
  const { hub, owner, priya, ravi, one, live, lines } = await setup();
  try {
    const all = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => one.add({ email: i % 2 ? EMAIL.priya : EMAIL.ravi, from_date: plus(i * 2), to_date: plus(i * 2) }));
    await hub.nib.oneSync(true);
    const n = () => live(me(priya)).length + live(me(ravi)).length;
    assert.equal(n(), 8);
    // one leave cancelled in One: an everyday thing, it goes through
    one.cancel(all[0]);
    await hub.nib.oneSync(true);
    assert.equal(n(), 7);
    assert.equal((await owner.request('admin.one.get')).held, null);
    // five of the seven at once: held
    for (const l of all.slice(1, 6)) one.cancel(l);
    await hub.nib.oneSync(true);
    assert.equal(n(), 7, 'nothing was taken off');
    assert.deepEqual([(await owner.request('admin.one.get')).held?.n, (await owner.request('admin.one.get')).held?.of], [5, 7]);
    const heldLines = () => lines(me(owner)).filter((r) => r.startsWith('one-held')).length;
    assert.equal(heldLines(), 1, 'the administrator is told');
    assert.equal(lines(me(priya)).filter((r) => r.startsWith('one-held')).length, 0, 'nobody else is');
    await hub.nib.oneSync(true); await hub.nib.oneSync(true);
    assert.deepEqual([n(), heldLines()], [7, 1], 'still held, and told once');
    await assert.rejects(priya.request('admin.one.release'), /./, 'only an administrator lets them through');
    // One shows two of them again (it was a mistake there): three left to cancel, which is no longer a mass cancellation
    for (const l of all.slice(1, 3)) { one.gone.delete(l.id); one.leaves.push(l); }
    await hub.nib.oneSync(true);
    assert.equal(n(), 4, 'the three really cancelled go; the two shown again were never touched');
    assert.equal((await owner.request('admin.one.get')).held, null);
    // again five at once (of four live notes plus new ones), and this time the administrator confirms
    const more = [11, 12, 13, 14].map((i) => one.add({ email: EMAIL.priya, from_date: plus(i * 2), to_date: plus(i * 2) }));
    await hub.nib.oneSync(true);
    assert.equal(n(), 8);
    for (const l of more) one.cancel(l);
    one.cancel(all[6]);
    await hub.nib.oneSync(true);
    assert.equal(n(), 8);
    assert.equal((await owner.request('admin.one.get')).held?.n, 5);
    await owner.request('admin.one.release');
    await hub.nib.oneSync(true);
    assert.equal((await owner.request('admin.one.get')).held, null);
    assert.equal(n(), 3, 'exactly the held ones went');
  } finally { one.close(); }
});

test('One’s database replaced (another server at the address): nothing is read or changed until an administrator takes it over; then everyone is linked afresh', async () => {
  const { hub, owner, priya, ravi, one, live } = await setup();
  try {
    one.add({ email: EMAIL.priya, from_date: plus(3), to_date: plus(3) });
    one.add({ email: EMAIL.ravi, from_date: plus(4), to_date: plus(4) });
    await hub.nib.oneSync(true);
    // a new, empty One answers at the same address with the same token: other numbers, no leave
    one.state.id = 'ffff0000ffff0000';
    one.leaves.length = 0; one.links.clear();
    for (const s of one.staff) s.id += 100;
    hub.nib.setClock(Date.now() + 11 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length + live(me(ravi)).length, 2, 'no note is taken off');
    const d = await priya.request('nib.one.day');
    assert.equal(d.day, null);
    assert.match(d.error ?? '', /not the Dexterity One this office was linked to/);
    await assert.rejects(priya.request('nib.one.permission', { kind: 'late', reason: 'Bus' }), /not the Dexterity One this office was linked to/);
    assert.ok(!one.state.bodies.some((b) => typeof b.body.uid === 'number' && b.body.uid > 100), 'nothing was asked of the new server by number');
    assert.equal((await owner.request('admin.one.get')).foreign, true);
    await assert.rejects(priya.request('admin.one.adopt'), /./);
    // leave still works meanwhile, noted here
    const r = await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(9), to: plus(9) });
    assert.ok(r.leave && r.done.includes('one-away'));
    // the administrator confirms: links are made again from the new server's own numbers, notes stay, unlinked
    assert.equal((await owner.request('admin.one.adopt')).foreign, false);
    await hub.nib.oneSync(true);
    assert.deepEqual(linkRows(hub).map((x) => x.one_id), [111, 112, 113]);
    assert.equal(live(me(priya)).length + live(me(ravi)).length, 3);
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM one_leaves').get()!.n, 0);
    assert.ok((await priya.request('nib.one.day')).day);
  } finally { hub.nib.setClock(null); one.close(); }
});

test('switched on in phases: each person’s first read is silent, whenever it comes; reading again or signing in again tells nobody; only later changes are news', async () => {
  const { hub, owner, priya, ravi, one, live, posts, lines } = await setup(false);
  try {
    // phase 1: only priya has a Directory email. Both already have approved leave in One
    await owner.request('admin.org.setProfile', { userId: me(ravi), email: '' });
    await owner.request('admin.org.setProfile', { userId: me(owner), email: '' });
    one.add({ email: EMAIL.priya, from_date: plus(2), to_date: plus(2) });
    one.add({ email: EMAIL.ravi, from_date: plus(3), to_date: plus(3) });
    const msgs = () => (hub.store.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n;
    const before = msgs();
    await owner.request('admin.one.set', { settings: one.settings });
    await hub.nib.oneSync(true); await hub.nib.oneSync(true);
    assert.deepEqual([live(me(priya)).length, live(me(ravi)).length], [1, 0]);
    assert.equal(msgs(), before, 'priya’s old leave: no message to anyone');
    // later a leave of priya's is approved: that is news, her lead is told, once
    await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(10), to: plus(10), leadIds: [me(ravi)] });
    one.leaves.at(-1)!.status = 'Approved';
    await hub.nib.oneSync(true); await hub.nib.oneSync(true);
    assert.deepEqual(posts(me(ravi), 'leave'), [live(me(priya)).find((x) => x.from_date === plus(10))!.id]);
    // phase 2: ravi joins later by signing in. His old leave is his baseline: silent, though the office's first read was long ago
    const then = [msgs(), posts(me(ravi), 'leave').length, posts(me(owner), 'leave').length, lines(me(ravi)).length];
    await ravi.request('nib.one.signin', { email: EMAIL.ravi, password: 'pw-12' });
    await hub.nib.oneSync(true);
    assert.equal(live(me(ravi)).length, 1);
    assert.deepEqual([msgs(), posts(me(ravi), 'leave').length, posts(me(owner), 'leave').length, lines(me(ravi)).length], then, 'nobody hears of it');
    // the hub restarts: what was baselined is in the database, not in memory
    assert.deepEqual(linkRows(hub).map((x) => [x.one_id, x.baselined]), [[11, 1], [12, 1]]);
    (hub.nib as unknown as { oneFeedSig: null; oneOffice: null }).oneFeedSig = null;
    (hub.nib as unknown as { oneOffice: null }).oneOffice = null;
    await hub.nib.oneSync(true);
    assert.deepEqual([msgs(), live(me(priya)).length, live(me(ravi)).length], [then[0], 2, 1]);
    // and priya's next approval is still news
    await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(14), to: plus(14), leadIds: [me(ravi)] });
    one.leaves.at(-1)!.status = 'Approved';
    await hub.nib.oneSync(true);
    assert.equal(posts(me(ravi), 'leave').length, then[1] + 1, 'her lead is told of the new one');
  } finally { one.close(); }
});

test('One put back to a build from before the bridge: noticed at the next call, said to be older (never a refused token), leave and day sheets go on', async () => {
  const { hub, owner, priya, ravi, one, live } = await setup();
  try {
    one.add({ email: EMAIL.priya, from_date: plus(3), to_date: plus(3) });
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1);
    assert.equal((await priya.request('nib.me')).one?.bridge, true);
    // rolled back, a moment after the hub last asked what One offers (that answer would be kept ten minutes)
    one.state.old = true;
    hub.nib.setClock(Date.now() + 40_000);   // past the shared day reading, well inside the ten minutes
    const d = await priya.request('nib.one.day');
    assert.equal(d.day, null);
    assert.match(d.error ?? '', /older than the bridge/);
    assert.doesNotMatch(d.error ?? '', /token/);
    assert.equal((await priya.request('nib.me')).one?.bridge, false, 'the apps are told: the leave form notes leave here again');
    for (const ask of [priya.request('nib.one.permission', { kind: 'late', reason: 'Bus' }), ravi.request('nib.one.decide', { kind: 'leave', id: 1, action: 'approve' }), ravi.request('nib.one.signin', { email: EMAIL.ravi, password: 'pw-12' })]) {
      await assert.rejects(ask, (e: Error) => /older than the bridge/.test(e.message) && !/token/.test(e.message));
    }
    // the office read: nothing changes, and no administrator is told to make a new token
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1, 'the note that followed One stays');
    assert.doesNotMatch((await priya.request('nib.one.office')).error ?? '', /token/);
    const v = await owner.request('admin.one.get');
    assert.doesNotMatch(JSON.stringify(v), /refused the token|Make a new one/);
    // leave works as before the bridge
    const r = await ravi.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(5), to: plus(5) });
    assert.ok(r.leave && !r.done.includes('one-asked'));
    // and back again: One updated, the hub notices within two minutes
    one.state.old = false;
    hub.nib.setClock(Date.now() + 40_000 + 121_000);
    assert.ok((await priya.request('nib.one.day')).day);
  } finally { hub.nib.setClock(null); one.close(); }
});

test('day sheets across a rollback and a hub restart: by the linked number, by email only for a One that is older, never marked failed for it', async () => {
  const { hub, owner, priya, ravi, one } = await setup();
  try {
    const sheet = async () => {
      const m = await priya.request('nib.start', { givers: [me(ravi)], items: [{ giverId: me(ravi), project: 'P-12', activity: 'Spools' }] });
      await priya.request('nib.wrap', { items: [{ id: m.items[0].id, status: 'done' }] });
    };
    await sheet();
    // the hub has just started: it has not yet asked One what it offers. Priya has a link, so nothing of hers goes by email
    const link = hub.one as unknown as { capsValue: unknown; capsAt: number };
    link.capsValue = null; link.capsAt = 0;
    one.state.status = 503;
    await hub.one.run(true);
    assert.deepEqual(one.written, [], 'One away: nothing sent');
    assert.equal((await owner.request('admin.one.get')).waiting, 1, 'and the day still waits (it is not dropped for want of an email route)');
    one.state.status = 200;
    link.capsValue = null; link.capsAt = 0;
    await hub.one.run(true);
    assert.deepEqual(one.written, [{ by: 'uid', who: 11 }], 'One asked first, then sent by the linked number');
    assert.ok(!one.state.bodies.some((b) => b.path === 'dlog/write' && b.body.email), 'no day sheet carried an email');

    // One is rolled back while the hub still believes it has the bridge: the number is refused there (404)
    one.written.length = 0;
    one.state.old = true;
    hub.one.queue(me(priya), today);
    await hub.one.run(true);
    let v = await owner.request('admin.one.get');
    const q = hub.store.db.prepare('SELECT failed, error FROM one_queue').all().map((r) => ({ ...r }));
    assert.deepEqual([one.written.length, v.waiting, q], [0, 1, [{ failed: 0, error: 'Dexterity One is older than the bridge: sent again by email.' }]], 'refused by the older One, asked afresh, and kept waiting: not failed');
    hub.nib.setClock(Date.now() + 61_000);
    await hub.one.run();
    v = await owner.request('admin.one.get');
    assert.deepEqual([one.written, v.failing.length, v.waiting], [[{ by: 'email', who: EMAIL.priya }], 0, 0], 'sent the way that One takes it, without anyone pressing Send now');
  } finally { hub.nib.setClock(null); one.close(); }
});

test('the office is read once in two minutes, however many timers and apps ask; a late arrival with no punch and no minutes is One’s to refuse', async () => {
  const { hub, priya, one } = await setup();
  try {
    const reads = () => one.state.bodies.filter((b) => b.path === 'office/read').length;
    await hub.nib.oneSync(true);
    const n = reads();
    const settled = () => (hub.nib as unknown as { oneSyncing: Promise<void> | null }).oneSyncing;
    for (let i = 0; i < 20; i++) { hub.nib.oneSyncDue(); await priya.request('nib.one.office'); }
    await settled();
    assert.equal(reads(), n, 'twenty ticks and twenty apps inside two minutes: not one more read of One');
    hub.nib.setClock(Date.now() + 121_000);
    for (let i = 0; i < 5; i++) hub.nib.oneSyncDue();
    await settled();
    assert.equal(reads(), n + 1, 'after two minutes: one read, not five');

    // One has no punch for her: it cannot work the minutes out, and says so in its words; with minutes it takes it
    one.state.punched = false;
    await assert.rejects(priya.request('nib.one.permission', { kind: 'late', reason: 'Bus' }), /Dexterity One: a permission covers 1 to 60 minutes/);
    assert.equal(one.perms.length, 0);
    await priya.request('nib.one.permission', { kind: 'late', reason: 'Bus', minutes: 20 });
    assert.deepEqual(one.perms.map((x) => [x.kind, x.minutes]), [['late', 20]]);
  } finally { hub.nib.setClock(null); one.close(); }
});

test('a permission is checked against One’s own rules before it is sent, and One’s refusal is shown in its words', async () => {
  const { hub, priya, one } = await setup();
  try {
    const sent = () => one.state.bodies.filter((b) => b.path === 'permission/apply').length;
    for (const [d, why] of [
      [{ kind: 'midday', reason: 'Bank' }, /Late arrival or early leaving/],
      [{ kind: 'late', reason: '  ' }, /Give a reason/],
      [{ kind: 'late', reason: 'Bus', day: plus(8) }, /Permissions are for this week/],
      [{ kind: 'late', reason: 'Bus', day: plus(-8) }, /Permissions are for this week/],
      [{ kind: 'late', reason: 'Bus', day: 'tomorrow' }, /Which day/],
      [{ kind: 'early', reason: 'Doctor' }, /how many minutes early/],
      [{ kind: 'early', reason: 'Doctor', minutes: 0 }, /1 to 60 minutes/],
      [{ kind: 'early', reason: 'Doctor', minutes: 61 }, /1 to 60 minutes/],
      [{ kind: 'early', reason: 'Doctor', minutes: 12.5 }, /1 to 60 minutes/],
      [{ kind: 'late', reason: 'Bus', minutes: '20' }, /1 to 60 minutes/],
    ] as const) await assert.rejects(priya.request('nib.one.permission', d as never), why, JSON.stringify(d));
    assert.equal(sent(), 0, 'One was not asked for any of them');
    // late: One works the minutes out from the punch. early: the person's minutes go with it. A day within the week either side is One's to judge
    await priya.request('nib.one.permission', { kind: 'late', reason: 'Bus', day: plus(-7) });
    await priya.request('nib.one.permission', { kind: 'early', reason: 'Doctor', minutes: 45, day: plus(7) });
    assert.deepEqual(one.state.bodies.filter((b) => b.path === 'permission/apply').map((b) => [b.body.kind, b.body.day, b.body.minutes, b.body.uid]), [['late', plus(-7), undefined, 11], ['early', plus(7), 45, 11]]);
    // One's own refusals (already asked, over the month's limit, a holiday…) come back as One worded them
    await assert.rejects(priya.request('nib.one.permission', { kind: 'early', reason: 'Again', minutes: 30, day: plus(7) }), /Dexterity One: you already asked for this/);
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM nib_leave').get()!.n, 0);
  } finally { one.close(); }
});

test('guests and bots never reach the leave note; an app from before this is told to update, in words it shows as an error', async () => {
  const { hub, owner, priya, one, live } = await setup();
  try {
    const p = priya.session!.me;
    for (const role of ['guest', 'bot'] as const) {
      await assert.rejects(hub.nib.leaveAsk({ ...p, role }, { kind: 'annual', from: plus(1), to: plus(1), viaOne: true }), /members of the office/);
      await assert.rejects(hub.nib.leaveCancelAsk({ ...p, role }, { id: 'x' }), /members of the office/);
      // every bridge op, on the hub, whatever the app sends; and Nib's own leave ops too
      for (const [op, d] of [['nib.one.day', {}], ['nib.one.today', {}], ['nib.one.office', {}], ['nib.one.signin', { email: EMAIL.priya, password: 'pw-11' }], ['nib.one.leave', { type: 'Casual', from: plus(1), to: plus(1) }],
        ['nib.one.permission', { kind: 'late', reason: 'Bus' }], ['nib.one.decide', { kind: 'leave', id: 1, action: 'approve' }], ['nib.one.cancel', { id: 1 }], ['nib.one.link', { on: false }],
        ['nib.leave', { kind: 'annual', from: plus(1), to: plus(1), viaOne: true }], ['nib.leave.cancel', { id: 'x' }], ['nib.leave.plan', { from: plus(1), to: plus(1) }]] as const) {
        hub.store.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, p.id);
        try { await assert.rejects(priya.request(op as never, d as never), /members of the office/, `${role} ${op}`); } finally { hub.store.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(p.role, p.id); }
      }
    }
    // and the same with One not connected at all
    await owner.request('admin.one.set', { clear: true });
    for (const role of ['guest', 'bot'] as const) {
      for (const [op, d] of [['nib.leave', { kind: 'annual', from: plus(1), to: plus(1) }], ['nib.leave.cancel', { id: 'x' }], ['nib.one.day', {}], ['nib.one.permission', { kind: 'late', reason: 'Bus' }]] as const) {
        hub.store.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, p.id);
        try { await assert.rejects(priya.request(op as never, d as never), /members of the office/, `${role} ${op}, One off`); } finally { hub.store.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(p.role, p.id); }
      }
    }
    await owner.request('admin.one.set', { settings: one.settings });
    await hub.nib.oneSync(true);
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM nib_leave').get()!.n, 0);
    // an older desktop app: it would show "Done. Enjoy the time off" for a request that is only pending, and cannot send a reason
    await assert.rejects(priya.request('nib.leave', { kind: 'annual', from: plus(1), to: plus(1) }), /Leave is asked for in Dexterity One now\. Update Dexterity Connect/);
    assert.equal(one.leaves.length, 0, 'nothing was asked in One');
    assert.equal(live(me(priya)).length, 0);
    assert.equal((await priya.request('nib.me')).one?.bridge, true, 'the new app is told One takes leave');
  } finally { one.close(); }
});

test('who acted goes to One with the linked employee number, never an email; nobody can be named by the app', async () => {
  const { priya, ravi, one } = await setup();
  try {
    await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(2), to: plus(2), reason: 'Family' });
    const sent = one.state.bodies.findLast((b) => b.path === 'leave/apply')!.body;
    assert.equal(sent.actor, 'Priya (dex' + String.fromCharCode(92) + 'priya)');
    assert.equal(sent.uid, UID[EMAIL.priya]);
    assert.equal(sent.email, undefined, 'no email is sent to act with');
    // an app naming someone else (an id, an email) changes nothing: the hub sends the caller's own linked number
    await ravi.request('nib.one.decide', { kind: 'leave', id: one.leaves[0].id, action: 'approve', uid: UID[EMAIL.owner], email: EMAIL.owner } as never);
    const dec = one.state.bodies.findLast((b) => b.path === 'leave/decide')!.body;
    assert.equal(dec.uid, UID[EMAIL.ravi]);
    assert.equal(one.leaves[0].status, 'Lead approved', 'decided as the lead he is, not as the final approver he named');
    for (const b of one.state.bodies) if (!['hello', 'link/find', 'link/verify', 'office/read'].includes(b.path)) assert.equal(typeof b.body.uid, 'number', `${b.path} goes by the linked number`);
  } finally { one.close(); }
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

test('One takes a leave request but answers too late: said to be sent (never "Connect only"), asked again under the same name, never two leaves in One', async () => {
  const { hub, priya, one, live, lines } = await setup();
  const asks = () => (hub.store.db.prepare('SELECT one_id, leave_id FROM one_leave_asks').all() as Array<{ one_id: number | null; leave_id: string | null }>).map((r) => ({ ...r }));
  try {
    one.state.swallow = true;
    const r = await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(3), to: plus(3) });
    assert.deepEqual([r.leave, r.done], [null, ['one-sent']]);
    assert.equal(one.leaves.length, 1, 'One did make the request');
    assert.equal(live(me(priya)).length, 0, 'nothing is noted in Connect');
    assert.equal(asks().length, 1);
    await assert.rejects(priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(3), to: plus(3) }), /still being confirmed with Dexterity One/);
    one.state.swallow = false;
    await hub.nib.oneSync(true);
    assert.equal(one.leaves.length, 1, 'asked again under the same name: still one leave in One');
    assert.deepEqual(asks(), []);
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask:')), 'she is told One has it');
    assert.equal(live(me(priya)).length, 0);
    one.leaves[0].status = 'Approved';
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1, 'approved in One: noted as any leave asked from here');
  } finally { one.close(); }
});

test('One silent for ten minutes after a late answer: noted in Connect meanwhile, and that note comes off when One shows the request rejected', async () => {
  const { hub, priya, one, live, lines } = await setup();
  const asks = () => (hub.store.db.prepare('SELECT one_id, leave_id FROM one_leave_asks').all() as Array<{ one_id: number | null; leave_id: string | null }>).map((r) => ({ ...r }));
  try {
    one.state.swallow = true;
    assert.deepEqual((await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(4), to: plus(4) })).done, ['one-sent']);
    one.state.swallow = false; one.state.status = 503;
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 0, 'inside the ten minutes: nothing concluded');
    hub.nib.setClock(Date.now() + 11 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1, 'still no word: she is noted away here');
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask-here:')));
    assert.equal(asks()[0].one_id, null);
    one.state.status = 200;
    hub.nib.setClock(Date.now() + 14 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(one.leaves.length, 1, 'One is back: the same request, not a second one');
    assert.equal(asks()[0].one_id, one.leaves[0].id);
    assert.equal(live(me(priya)).length, 1, 'waiting in One: the note stays');
    one.leaves[0].status = 'Rejected';
    hub.nib.setClock(Date.now() + 17 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 0, 'rejected in One: the Connect note is taken off');
    assert.deepEqual(asks(), []);
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask-off:')));
  } finally { hub.nib.setClock(null); one.close(); }
});

test('a late answer, and One never made the request: asked again, One refuses by its rule, she is told in its words and nothing is noted', async () => {
  const { hub, priya, one, live, lines } = await setup();
  try {
    one.state.swallow = true;
    assert.deepEqual((await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(5), to: plus(5) })).done, ['one-sent']);
    one.state.swallow = false; one.leaves.length = 0; one.refs.clear();
    one.state.applyNo = 'leave is closed for this month';
    await hub.nib.oneSync(true);
    assert.equal(one.leaves.length, 0);
    assert.equal(live(me(priya)).length, 0);
    assert.equal((hub.store.db.prepare('SELECT count(*) AS n FROM one_leave_asks').get() as { n: number }).n, 0);
    const said = hub.store.db.prepare(`SELECT m.body FROM nib_posts p JOIN messages m ON m.id = p.message_id WHERE p.kind = 'line' AND p.ref LIKE 'one-ask-no:%'`).get() as { body: string } | undefined;
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask-no:')));
    if (said) assert.match(said.body, /leave is closed for this month/);
  } finally { one.close(); }
});

test('the token is withdrawn in One with many day sheets waiting: one refused call a run, every day backs off together, none is failed', async () => {
  const { hub, owner, priya, one } = await setup();
  try {
    await hub.nib.oneSync(true);
    const q = hub.store.db.prepare('INSERT OR REPLACE INTO one_queue (user_id, date, due_at, first_at, tries, failed) VALUES (?, ?, ?, ?, 0, 0)');
    hub.store.db.prepare('DELETE FROM one_queue').run();
    for (let i = 1; i <= 12; i++) {
      const day = plus(-i);
      hub.store.db.prepare(`INSERT INTO nib_items (id, user_id, date, activity, status, source, created_at, updated_at) VALUES (?, ?, ?, 'Check ISO', 'done', 'typed', ?, ?)`).run(`w${i}`, me(priya), day, Date.now(), Date.now());
      hub.store.db.prepare(`INSERT OR REPLACE INTO nib_days (user_id, date, state, sent_at) VALUES (?, ?, 'sent', ?)`).run(me(priya), day, Date.now());
      q.run(me(priya), day, Date.now() - 1000, Date.now() - 1000);
    }
    one.state.status = 401;
    one.state.calls.length = 0;
    await hub.one.run();
    const rows = hub.store.db.prepare('SELECT due_at, tries, failed FROM one_queue').all() as Array<{ due_at: number; tries: number; failed: number }>;
    assert.equal(rows.length, 12);
    assert.ok(rows.every((r) => r.failed === 0), 'none is failed for a token that can be put right');
    assert.ok(rows.every((r) => r.due_at > Date.now() + 30_000), 'all of them back off together');
    assert.equal(rows.filter((r) => r.tries === 1).length, 1, 'only the first was tried');
    assert.ok(one.state.calls.filter((c) => c.endsWith('dlog/write')).length <= 1 && one.state.calls.length <= 4, `a handful of calls, not one set for each day: ${one.state.calls.join(',')}`);
    assert.match((await owner.request('admin.one.get')).failing[0]?.error ?? '', /refused the token/);
  } finally { one.close(); }
});

test('a One that does not answer a repeated request name: a late answer is handled as before, noted in Connect, nothing asked again', async () => {
  const { hub, priya, one, live } = await setup();
  try {
    one.state.norefs = true;
    hub.nib.setClock(Date.now() + 11 * 60_000);   // what One offers is asked afresh
    one.state.swallow = true;
    const r = await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(3), to: plus(3) });
    assert.ok(r.leave && r.done.includes('one-away'));
    assert.equal(live(me(priya)).length, 1);
    assert.equal((hub.store.db.prepare('SELECT count(*) AS n FROM one_leave_asks').get() as { n: number }).n, 0);
    assert.ok(!one.state.bodies.some((b) => b.path === 'leave/apply' && 'ref' in b.body), 'no request name is sent to a One that would not know it');
  } finally { hub.nib.setClock(null); one.close(); }
});

test('a request is on record before it is sent; a second press meanwhile is refused; One not taking the token keeps it waiting; given up with a word', async () => {
  const { hub, priya, one, live, lines } = await setup();
  const n = () => (hub.store.db.prepare('SELECT count(*) AS n FROM one_leave_asks').get() as { n: number }).n;
  try {
    one.state.swallow = true;
    const first = priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(6), to: plus(6) });
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(n(), 1, 'on record while One is still thinking');
    await assert.rejects(priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(6), to: plus(6) }), /still being confirmed with Dexterity One/);
    assert.deepEqual((await first).done, ['one-sent']);
    assert.equal(one.leaves.length, 1);
    // the hub's token is not taken (a 403 without words): the link's trouble. The request waits, she is shown nothing of it
    one.state.swallow = false; one.state.status = 403; one.state.bare = true;
    const before = lines(me(priya)).length;
    await hub.nib.oneSync(true);
    assert.equal(n(), 1);
    assert.equal(lines(me(priya)).length, before, 'no token message for her');
    assert.equal(live(me(priya)).length, 0);
    // a week on, still nothing: stopped, and she is told where it stands
    hub.nib.setClock(Date.now() + 2 * 86400_000);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1, 'noted here meanwhile (after ten minutes)');
    hub.store.db.prepare('UPDATE one_leave_asks SET created_at = created_at - ?').run(8 * 86400_000);
    await hub.nib.oneSync(true);
    assert.equal(n(), 0);
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask-end:')), 'told that asking has stopped');
    assert.equal(live(me(priya)).length, 1, 'the Connect note stays');
  } finally { hub.nib.setClock(null); one.close(); }
});

test('one person refused by One in its words: their day sheet backs off alone, the others go the same run', async () => {
  const { hub, priya, ravi, one } = await setup();
  try {
    await hub.nib.oneSync(true);
    hub.store.db.prepare('DELETE FROM one_queue').run();
    const day = plus(-1);
    for (const [i, u] of [me(priya), me(ravi)].entries()) {
      hub.store.db.prepare(`INSERT INTO nib_items (id, user_id, date, activity, status, source, created_at, updated_at) VALUES (?, ?, ?, 'Check ISO', 'done', 'typed', ?, ?)`).run(`p${i}`, u, day, Date.now(), Date.now());
      hub.store.db.prepare(`INSERT OR REPLACE INTO nib_days (user_id, date, state, sent_at) VALUES (?, ?, 'sent', ?)`).run(u, day, Date.now());
      hub.store.db.prepare('INSERT INTO one_queue (user_id, date, due_at, first_at, tries, failed) VALUES (?, ?, ?, ?, 0, 0)').run(u, day, Date.now() - 2000 + i, Date.now() - 2000);
    }
    one.state.notLinked = 11;   // Priya's number
    one.written.length = 0;
    await hub.one.run();
    const rows = hub.store.db.prepare('SELECT user_id, due_at FROM one_queue').all() as Array<{ user_id: string; due_at: number }>;
    assert.deepEqual(rows.map((r) => r.user_id), [me(priya)], 'hers waits; his went');
    assert.equal(one.written.length, 1);
  } finally { one.close(); }
});

test('the office is read while a leave request is still out: it is not sent a second time, and she hears of it once', async () => {
  const { hub, priya, one, lines } = await setup();
  try {
    one.state.slow = 3000;
    const before = lines(me(priya)).length;
    const asked = priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(7), to: plus(7) });
    await new Promise((r) => setTimeout(r, 800));
    assert.equal((hub.store.db.prepare('SELECT count(*) AS n FROM one_leave_asks').get() as { n: number }).n, 1);
    const calls = () => one.state.bodies.filter((b) => b.path === 'leave/apply').length;
    assert.equal(calls(), 1);
    one.state.slow = 0;   // a repeat, if one were sent, would be answered at once
    // `oneAsks` itself, while the first call is still out (a full read would wait behind that call's own)
    await (hub.nib as unknown as { oneAsks(): Promise<void> }).oneAsks();
    assert.equal(calls(), 1, 'exactly one request to One');
    assert.deepEqual((await asked).done, ['one-asked']);
    await hub.nib.oneSync(true);
    assert.equal(calls(), 1);
    assert.equal(one.leaves.length, 1);
    assert.equal((hub.store.db.prepare('SELECT count(*) AS n FROM one_leave_asks').get() as { n: number }).n, 0);
    assert.equal(lines(me(priya)).length, before, 'her answer is the form itself: no stray line from Nib');
  } finally { one.close(); }
});

// ------------------------------------------------------------ requests are never made twice (B1-B5)
const askRows = (hub: { store: { db: { prepare(q: string): { all(): unknown[] } } } }) => (hub.store.db.prepare('SELECT what, one_id, leave_id, cancelled FROM one_leave_asks ORDER BY created_at').all() as Array<{ what: string; one_id: number | null; leave_id: string | null; cancelled: number }>).map((r) => ({ ...r }));

test('a permission, or a leave asked on One’s own form, that One takes but answers too late: said to be pending, a second press refused, asked again under the same name, never two in One', async () => {
  const { hub, priya, one, lines } = await setup();
  try {
    one.state.swallow = true;
    await assert.rejects(priya.request('nib.one.permission', { kind: 'early', reason: 'Doctor', minutes: 30 }), /has not answered yet\. Your permission \(leaving early\) for .* was sent and is being confirmed/);
    assert.equal(one.perms.length, 1, 'One did make the request');
    assert.deepEqual(askRows(hub), [{ what: 'permission', one_id: null, leave_id: null, cancelled: 0 }], 'on record, under its name');
    assert.equal(typeof one.state.bodies.findLast((b) => b.path === 'permission/apply')!.body.ref, 'string', 'the request carries a name');
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask-sent:')), 'and Nib keeps the word that it is pending');
    one.state.swallow = false;
    // the manual retry: refused here, so it cannot become a second request; another kind that day is its own request
    await assert.rejects(priya.request('nib.one.permission', { kind: 'early', reason: 'Doctor', minutes: 30 }), /still being confirmed with Dexterity One/);
    assert.equal(one.state.bodies.filter((b) => b.path === 'permission/apply').length, 1);
    await hub.nib.oneSync(true);
    assert.equal(one.perms.length, 1, 'asked again under the same name: still one permission in One');
    const sent = one.state.bodies.filter((b) => b.path === 'permission/apply').map((b) => b.body.ref);
    assert.equal(sent.length, 2);
    assert.equal(sent[0], sent[1], 'the repeat goes under the same name');
    assert.deepEqual(askRows(hub), []);
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask:')), 'she is told One has it');
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM nib_leave').get()!.n, 0, 'a permission never makes a leave note');

    // the same for a leave asked on One's own form (One's type, any dates One allows): no note in Connect, whatever the wait
    one.state.swallow = true;
    await assert.rejects(priya.request('nib.one.leave', { type: 'Casual', from: plus(2), to: plus(2), reason: 'Family' }), /has not answered yet\. Your leave on .* was sent and is being confirmed/);
    assert.equal(one.leaves.length, 1);
    assert.deepEqual(askRows(hub), [{ what: 'leave', one_id: null, leave_id: null, cancelled: 0 }]);
    await assert.rejects(priya.request('nib.one.leave', { type: 'Casual', from: plus(2), to: plus(3) }), /still being confirmed with Dexterity One/);
    await assert.rejects(priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(2), to: plus(2) }), /still being confirmed with Dexterity One/);
    one.state.swallow = false; one.state.status = 503;
    hub.nib.setClock(Date.now() + 11 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(hub.store.db.prepare('SELECT COUNT(*) AS n FROM nib_leave').get()!.n, 0, 'no Connect note is made for it after ten minutes');
    assert.equal(askRows(hub).length, 1, 'it keeps waiting');
    one.state.status = 200;
    hub.nib.setClock(Date.now() + 14 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(one.leaves.length, 1, 'still one leave in One');
    assert.deepEqual(askRows(hub), []);
  } finally { hub.nib.setClock(null); one.close(); }
});

test('a permission that One refuses on the repeat by its own rule is told in One’s words; a One without request names is asked once and nothing waits', async () => {
  const { hub, priya, one, lines } = await setup();
  try {
    one.state.swallow = true;
    await assert.rejects(priya.request('nib.one.permission', { kind: 'early', reason: 'Doctor', minutes: 30 }), /has not answered yet/);
    one.state.swallow = false; one.perms.length = 0; one.refs.clear();
    one.state.applyNo = 'no permissions left this month';
    await hub.nib.oneSync(true);
    assert.deepEqual(askRows(hub), []);
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask-no:')), 'told it was not taken');
    const said = hub.store.db.prepare(`SELECT m.body FROM nib_posts p JOIN messages m ON m.id = p.message_id WHERE p.kind = 'line' AND p.ref LIKE 'one-ask-no:%'`).get() as { body: string } | undefined;
    if (said) assert.match(said.body, /permission \(leaving early\).*no permissions left this month/);
    // an older One (no `refs`): one call, no name, nothing kept; the timeout is shown as what it is
    one.state.applyNo = ''; one.state.norefs = true;
    hub.nib.setClock(Date.now() + 11 * 60_000);   // what One offers is asked afresh
    one.state.swallow = true;
    await assert.rejects(priya.request('nib.one.permission', { kind: 'early', reason: 'Doctor', minutes: 30, day: plus(1) }), /did not answer in time/);
    assert.deepEqual(askRows(hub), []);
    assert.ok(!('ref' in one.state.bodies.findLast((b) => b.path === 'permission/apply')!.body), 'no request name is sent to a One that would not know it');
  } finally { hub.nib.setClock(null); one.close(); }
});

test('the connection is lost after One took the leave request: nothing is concluded, the request is kept and asked again under the same name', async () => {
  const { hub, priya, one, live, lines } = await setup();
  try {
    one.state.drop = true;
    const r = await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(3), to: plus(3) });
    assert.deepEqual([r.leave, r.done], [null, ['one-sent']], 'not "noted in Connect only": One may hold it');
    assert.equal(one.leaves.length, 1, 'One did make the request');
    assert.equal(live(me(priya)).length, 0);
    assert.deepEqual(askRows(hub), [{ what: 'leave', one_id: null, leave_id: null, cancelled: 0 }]);
    one.state.drop = false;
    await hub.nib.oneSync(true);
    assert.equal(one.leaves.length, 1, 'the same request, not a second one');
    assert.deepEqual(askRows(hub), []);
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask:')));
    one.leaves[0].status = 'Approved';
    await hub.nib.oneSync(true);
    assert.deepEqual(live(me(priya)).map((n) => n.from_date), [plus(3)], 'one note, when One approves');
  } finally { one.close(); }
});

test('an overlap or a 409 on asking again is not a "no": One is asked what it lists, the Connect note is never taken off for it, and she is not told "not taken"', async () => {
  const { hub, priya, one, live, lines } = await setup();
  try {
    // One made the request, lost the name: the repeat collides with the request itself
    one.state.drop = true;
    assert.deepEqual((await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(3), to: plus(3) })).done, ['one-sent']);
    one.state.drop = false; one.state.status = 503;
    hub.nib.setClock(Date.now() + 11 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1, 'noted in Connect meanwhile');
    one.state.status = 200; one.refs.clear();
    hub.nib.setClock(Date.now() + 14 * 60_000);
    await hub.nib.oneSync(true);
    assert.ok(one.state.bodies.some((b) => b.path === 'person/read'), 'One was asked what it lists');
    assert.equal(one.leaves.length, 1);
    assert.equal(live(me(priya)).length, 1, 'the note stays');
    assert.ok(!lines(me(priya)).some((x) => x.startsWith('one-ask-no:')), 'never told "not taken"');
    assert.deepEqual(askRows(hub).map((a) => a.one_id), [one.leaves[0].id], 'the request One lists is the one asked for');
    // a 409, and One lists no such request: unresolved. Told to check in One; the note made here stays
    one.state.drop = true;
    assert.deepEqual((await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(6), to: plus(6) })).done, ['one-sent']);
    one.state.drop = false; one.state.status = 503;
    hub.nib.setClock(Date.now() + 26 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 2);
    one.state.status = 200; one.state.refTaken = true;
    one.leaves.splice(one.leaves.findIndex((l) => l.from_date === plus(6)), 1);
    hub.nib.setClock(Date.now() + 28 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 2, 'the Connect note is not cancelled on a 409');
    assert.ok(!lines(me(priya)).some((x) => x.startsWith('one-ask-no:')));
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask-end:')), 'told to check in Dexterity One');
    assert.equal(askRows(hub).filter((a) => a.one_id === null).length, 0, 'and it is not asked for ever');
  } finally { hub.nib.setClock(null); one.close(); }
});

test('the Connect-only note is cancelled while One has not answered: when One turns out to hold the request it is cancelled there too, and she is told; One refusing is said plainly', async () => {
  const { hub, priya, one, live, lines } = await setup();
  try {
    one.state.drop = true;
    assert.deepEqual((await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(3), to: plus(3) })).done, ['one-sent']);
    one.state.drop = false; one.state.status = 503;
    hub.nib.setClock(Date.now() + 11 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1);
    await priya.request('nib.leave.cancel', { id: live(me(priya))[0].id });
    assert.equal(live(me(priya)).length, 0);
    assert.deepEqual(askRows(hub).map((a) => [a.one_id, a.cancelled]), [[null, 1]], 'the cancellation is on record with the request');
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask-cancel:')), 'told that One is still to be asked');
    one.state.status = 200;
    hub.nib.setClock(Date.now() + 14 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(one.leaves.length, 0, 'One had the request: cancelled there too');
    assert.equal(one.state.bodies.filter((b) => b.path === 'leave/cancel').length, 1);
    assert.deepEqual(askRows(hub), []);
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask-cancelled:')));
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 0, 'she is not marked away again');

    // One decided meanwhile and will not let her cancel: said plainly
    one.state.drop = true;
    assert.deepEqual((await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(6), to: plus(6) })).done, ['one-sent']);
    one.state.drop = false; one.state.status = 503;
    hub.nib.setClock(Date.now() + 26 * 60_000);
    await hub.nib.oneSync(true);
    await priya.request('nib.leave.cancel', { id: live(me(priya))[0].id });
    one.leaves[0].status = 'Approved';
    one.state.status = 200;
    hub.nib.setClock(Date.now() + 28 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(one.leaves.length, 1, 'One kept it');
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask-cancel-no:')), 'told that it stands in One');
    assert.deepEqual(askRows(hub), []);
  } finally { hub.nib.setClock(null); one.close(); }
});

test('One refuses the hub’s token: the administrators get one line from Nib, nobody else any; again only after One took the token meanwhile', async () => {
  const { hub, owner, priya, one, lines } = await setup();
  const told = (uid: string) => lines(uid).filter((x) => x.startsWith('one-token:')).length;
  try {
    one.state.status = 401;
    hub.nib.setClock(Date.now() + 11 * 60_000);   // what One offers is asked afresh
    await hub.nib.oneSync(true);
    await hub.nib.oneSync(true);
    hub.nib.setClock(Date.now() + 22 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(told(me(owner)), 1, 'once, not at every read');
    assert.equal(told(me(priya)), 0, 'the token is the administrators’ matter');
    one.state.status = 200;
    hub.nib.setClock(Date.now() + 33 * 60_000);
    await hub.nib.oneSync(true);
    one.state.status = 401;
    hub.nib.setClock(Date.now() + 44 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(told(me(owner)), 2, 'refused again after working: told again');
    // One away, or answering 5xx, is not a refused token
    one.state.status = 200;
    hub.nib.setClock(Date.now() + 55 * 60_000);
    await hub.nib.oneSync(true);
    one.state.status = 503;
    hub.nib.setClock(Date.now() + 66 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(told(me(owner)), 2);
  } finally { hub.nib.setClock(null); one.close(); }
});

test('a cancelled ask never cancels a request the person made in One themselves: only an id One answers under the request name is cancelled there', async () => {
  const { hub, priya, one, live, lines } = await setup();
  try {
    one.state.drop = true;
    assert.deepEqual((await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(3), to: plus(3) })).done, ['one-sent']);
    // One never recorded it
    one.state.drop = false; one.leaves.length = 0; one.refs.clear();
    one.state.status = 503;
    hub.nib.setClock(Date.now() + 11 * 60_000);
    await hub.nib.oneSync(true);
    assert.equal(live(me(priya)).length, 1, 'noted in Connect meanwhile');
    // she applies for the same days in Dexterity One itself, then cancels the Connect note
    const direct = one.add({ email: EMAIL.priya, from_date: plus(3), to_date: plus(3), status: 'Pending' });
    await priya.request('nib.leave.cancel', { id: live(me(priya))[0].id });
    one.state.status = 200;
    hub.nib.setClock(Date.now() + 14 * 60_000);
    await hub.nib.oneSync(true);
    assert.deepEqual(one.leaves.map((l) => l.id), [direct.id], 'her own request in One is left as it is');
    assert.equal(one.state.bodies.filter((b) => b.path === 'leave/cancel').length, 0, 'nothing was cancelled in One');
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask-left:')), 'she is told it was left');
    assert.ok(!lines(me(priya)).some((x) => x.startsWith('one-ask-cancelled:')));
    assert.deepEqual(askRows(hub), []);

    // a request of another type for the same days, or one One shows as cancelled, is not "One has your request"
    one.leaves.length = 0;
    one.state.drop = true;
    assert.deepEqual((await priya.request('nib.leave', { viaOne: true, kind: 'annual', from: plus(6), to: plus(6) })).done, ['one-sent']);
    one.state.drop = false; one.leaves.length = 0; one.refs.clear();
    one.add({ email: EMAIL.priya, type: 'Sick', from_date: plus(6), to_date: plus(6), status: 'Pending' });
    await hub.nib.oneSync(true);
    assert.ok(!lines(me(priya)).some((x) => x.startsWith('one-ask:')), 'not told One has her request');
    assert.ok(lines(me(priya)).some((x) => x.startsWith('one-ask-end:')), 'told to check in Dexterity One');
  } finally { hub.nib.setClock(null); one.close(); }
});
