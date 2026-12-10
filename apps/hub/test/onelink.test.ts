// Nib's day sheets into Dexterity One's daily log (Connect feature I2; docs/ONE-DAYLOG.md), against a fake One that
// answers like One's /api/connect/dlog/read|write over https with its own certificate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { office, me } from './office.ts';
import { loadOrCreateCertificate } from '../src/tls.ts';
import { localDate } from '../src/work.ts';

interface Line { id: number; email: string; day: string; ref: string | null; job: string | null; task: string | null; description: string | null; planned: number | null; actual: number | null; source: string; sig: string }
const JOBS = new Set(['p12']);
const norm = (j: unknown) => String(j ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const sigOf = (l: Pick<Line, 'job' | 'task' | 'description' | 'planned' | 'actual'>) => JSON.stringify([l.job, l.task, l.description, l.planned, l.actual]);

async function fakeOne() {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-one-'));
  const cert = loadOrCreateCertificate(certDir, 'one.office.test');
  const lines: Line[] = [];
  const seen: Array<{ path: string; auth: string | undefined; body: Record<string, unknown> }> = [];
  const state = { status: 200 };
  let next = 1;
  const srv = https.createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      const body = JSON.parse(b || '{}') as Record<string, unknown>;
      seen.push({ path: req.url ?? '', auth: req.headers.authorization, body });
      const send = (st: number, x: unknown) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(x)); };
      if (state.status !== 200) return send(state.status, { error: 'away' });
      if (req.headers.authorization !== 'Bearer dxo_testtoken_0123456789abcdef') return send(401, { error: 'the token from Dexterity One is missing or was withdrawn' });
      if (body.email !== 'priya@dexterity.example') return send(404, { error: 'no active person in Dexterity One has that email' });
      const mine = lines.filter((l) => l.email === body.email && l.day === body.day);
      if (req.url === '/api/connect/dlog/read') {
        return send(200, { entries: mine.map((l) => ({ id: l.id, job: l.job, task: l.task, description: l.description, planned: l.planned, actual: l.actual, source: l.source, ref: l.ref, changed: !!l.ref && sigOf(l) !== l.sig })) });
      }
      const results = (body.entries as Array<Record<string, unknown>>).map((e) => {
        const job = JOBS.has(norm(e.job)) ? 'P-12' : null;
        const rec = { job, task: (e.task as string) ?? null, description: (e.description as string) ?? null, planned: (e.planned as number) ?? null, actual: (e.actual as number) ?? null };
        const cur = lines.find((l) => l.email === body.email && l.ref === e.ref);
        if (cur && sigOf(cur) !== cur.sig) return { ref: e.ref, id: cur.id, status: 'changed' };
        if (cur) { Object.assign(cur, rec, { day: body.day, sig: sigOf(rec) }); return { ref: e.ref, id: cur.id, status: 'updated', unassigned: !job }; }
        const l: Line = { id: next++, email: body.email as string, day: body.day as string, ref: e.ref as string, ...rec, source: 'connect', sig: sigOf(rec) };
        lines.push(l);
        return { ref: e.ref, id: l.id, status: 'created', unassigned: !job };
      });
      send(200, { results });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  const settings = (fp = cert.fingerprint) => JSON.stringify({ one: { url: `https://127.0.0.1:${port}`, fingerprint: fp.replace(/:/g, '').toLowerCase(), token: 'dxo_testtoken_0123456789abcdef' } });
  const close = () => { srv.closeAllConnections(); srv.close(); fs.rmSync(certDir, { recursive: true, force: true }); };
  return { lines, seen, state, settings, close, nextId: () => next++ };
}

async function setup() {
  const o = await office();
  const { owner, priya, ravi } = o;
  await owner.request('admin.nib.set', {
    givers: [{ userId: me(ravi), kind: 'area', scope: 'Area 4' }], managers: [me(owner)], workdays: [0, 1, 2, 3, 4, 5, 6],
    projects: [{ code: 'P-12', name: 'Refinery revamp' }], startPromptAt: '09:45', wrapAt: '18:00', digestAt: '19:00', followUpAt: '21:00', nudgeLimit: 3,
  });
  await owner.request('admin.org.setProfile', { userId: me(priya), email: 'priya@dexterity.example' });
  const one = await fakeOne();
  return { ...o, one };
}

test('an administrator pastes One’s settings; the token stays on the hub and One is trusted only by its certificate', async () => {
  const { owner, priya, hub, one } = await setup();
  try {
    await assert.rejects(priya.request('admin.one.set', { settings: one.settings() }), /Only administrators/);
    await assert.rejects(owner.request('admin.one.set', { settings: 'not the settings' }), /Paste the settings/);
    await assert.rejects(owner.request('admin.one.set', { settings: JSON.stringify({ one: { url: 'http://one.office.test', token: 'dxo_testtoken_0123456789abcdef' } }) }), /https/);
    // another certificate: the token is never sent
    await owner.request('admin.one.set', { settings: one.settings('AB'.repeat(32)) });
    const bad = await owner.request('admin.one.test');
    assert.equal(bad.ok, false);
    assert.match(bad.error ?? '', /different certificate/);
    assert.equal(one.seen.length, 0);
    const v = await owner.request('admin.one.set', { settings: one.settings() });
    assert.equal(v.configured, true);
    assert.ok(!JSON.stringify(v).includes('dxo_'), 'the token never goes back to the Control room');
    assert.ok(!JSON.stringify(hub.store.db.prepare(`SELECT value FROM meta WHERE key = 'one_token'`).get()).includes('dxo_'), 'sealed at rest');
    assert.deepEqual(await owner.request('admin.one.test').then((r) => r.ok), true);
    assert.equal((await priya.request('nib.me')).one?.linked, true);
  } finally { one.close(); }
});

test('a wrap-up reaches One once; an edit updates the same line; a line changed in One stays One’s', async () => {
  const { owner, priya, ravi, hub, one } = await setup();
  try {
    await owner.request('admin.one.set', { settings: one.settings() });
    let m = await priya.request('nib.start', { givers: [me(ravi)], items: [
      { giverId: me(ravi), project: 'P-12', activity: 'Isometrics area 4', qty: { done: 0, total: 12, unit: 'isos' } },
      { giverId: me(ravi), project: 'X-99', activity: 'Check MTO' },
    ] });
    const [iso, mto] = m.items;
    m = await priya.request('nib.wrap', { items: [{ id: iso.id, done: 9 }, { id: mto.id, status: 'done' }] });
    assert.equal(m.day.state, 'sent');
    assert.deepEqual(m.items.map((x) => x.one), ['waiting', 'waiting']);
    await hub.one.run(true);
    assert.equal(one.lines.length, 2);
    assert.deepEqual(one.lines.map((l) => [l.ref, l.job, l.task, l.planned, l.actual]), [[`nib:${iso.id}`, 'P-12', 'Isometrics area 4', 12, 9], [`nib:${mto.id}`, null, 'Check MTO', null, null]]);
    assert.match(one.lines[0].description ?? '', /9 \/ 12 isos · going on · from Ravi/);
    m = await priya.request('nib.me');
    assert.deepEqual(m.items.map((x) => x.one), ['sent', 'unassigned']);
    // nothing is waiting: running again sends nothing
    const calls = one.seen.length;
    await hub.one.run(true);
    assert.equal(one.seen.length, calls);

    // changed after sending: the same line in One, no second one
    await priya.request('nib.wrap', { items: [{ id: iso.id, done: 12, status: 'done' }] });
    await hub.one.run(true);
    assert.equal(one.lines.length, 2);
    assert.equal(one.lines[0].actual, 12);

    // someone changes the MTO line in One; Nib's next send does not overwrite it
    one.lines[1].actual = 3;
    await priya.request('nib.wrap', { items: [{ id: mto.id, note: 'Sent to Ravi' }] });
    await hub.one.run(true);
    assert.equal(one.lines[1].actual, 3);
    assert.deepEqual((await priya.request('nib.me')).items.map((x) => x.one), ['sent', 'changed']);
  } finally { one.close(); }
});

test('One away: the day waits and arrives once when One is back; the sheet reached the lead anyway', async () => {
  const { owner, priya, ravi, hub, one } = await setup();
  try {
    await owner.request('admin.one.set', { settings: one.settings() });
    const m = await priya.request('nib.start', { givers: [me(ravi)], items: [{ giverId: me(ravi), project: 'P-12', activity: 'Supports' }] });
    one.state.status = 503;
    await priya.request('nib.wrap', { items: [{ id: m.items[0].id, status: 'done' }] });
    await hub.one.run(true);
    assert.equal(one.lines.length, 0);
    const v = await owner.request('admin.one.get');
    assert.equal(v.waiting, 1);
    assert.match(v.failing[0].error, /answered 503/);
    assert.equal((await priya.request('nib.me')).items[0].one, 'waiting');
    const lead = await ravi.request('nib.card', { kind: 'lead', ref: localDate(hub.nib.now()) });
    assert.ok(lead.kind === 'lead' && JSON.stringify(lead).includes('Supports'), 'the lead has the sheet');
    // not due yet: an ordinary run leaves it
    one.state.status = 200;
    await hub.one.run();
    assert.equal(one.lines.length, 0);
    assert.equal((await owner.request('admin.one.send')).waiting, 0);
    assert.equal(one.lines.length, 1);
    await hub.one.run(true);
    assert.equal(one.lines.length, 1, 'once');
  } finally { one.close(); }
});

test('a person turns the link off: nothing goes to One; what is already in One shows in the wrap-up', async () => {
  const { owner, priya, ravi, hub, one } = await setup();
  try {
    await owner.request('admin.one.set', { settings: one.settings() });
    // typed straight into One today
    one.lines.push({ id: one.nextId(), email: 'priya@dexterity.example', day: localDate(hub.nib.now()), ref: null, job: 'P-12', task: 'GA review', description: null, planned: 2, actual: 2, source: 'web', sig: '' });
    const t = await priya.request('nib.one.today');
    assert.deepEqual([t.linked, t.on, t.error, t.entries.map((e) => [e.task, e.job, e.fromConnect])], [true, true, null, [['GA review', 'P-12', false]]]);

    const off = await priya.request('nib.one.link', { on: false });
    assert.deepEqual(off.one, { linked: true, on: false, bridge: false, mine: false });
    const m = await priya.request('nib.start', { givers: [me(ravi)], items: [{ giverId: me(ravi), project: 'P-12', activity: 'Spools' }] });
    const w = await priya.request('nib.wrap', { items: [{ id: m.items[0].id, status: 'done' }] });
    assert.equal(w.items[0].one, undefined);
    await hub.one.run(true);
    assert.equal(one.lines.length, 1, 'only the line typed in One');
    assert.equal((await priya.request('nib.one.today')).on, false);
    // someone One does not know: One refuses the day, and the chip says so
    await priya.request('nib.one.link', { on: true });
    await owner.request('admin.org.setProfile', { userId: me(priya), email: 'someone.else@dexterity.example' });
    await priya.request('nib.wrap', { items: [{ id: m.items[0].id, note: 'again' }] });
    await hub.one.run(true);
    assert.equal((await priya.request('nib.me')).items[0].one, 'refused');
    assert.match((await owner.request('admin.one.get')).failing[0].error, /no active person/);
  } finally { one.close(); }
});
