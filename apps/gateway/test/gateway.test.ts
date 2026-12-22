// The gateway Worker in Cloudflare's local runtime (wrangler dev, as the hub's remote tests run
// it), with a scripted hub on the other side: Dexterity Meet's pages (the landing shell holds no
// meeting data, strict headers, assets by content, old /m/ links redirected, the meeting site's
// address taking over from the gateway's), the page's questions (only allowed fields pass, one
// answer for nothing-here, limits per address, wrong passcodes counted with the socket's), guest
// sockets relayed to the hub as guest frames and back, connection limits, and guests dropped when
// the hub goes. Requests carry a CF-Connecting-IP of their own (the local runtime keeps it), so
// each test's limits are its own.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto, { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import WebSocket from 'ws';
import { loadOrCreateCertificate } from '../../hub/src/tls.ts';
import { setupCode } from '@dex/core/remote';
import { runJoin } from './join-page.ts';
import type { Joined } from './join-page.ts';

let base = '';
let skip: string | false = false;
let stop: () => Promise<void> = async () => {};
const persist = fs.mkdtempSync(path.join(os.tmpdir(), 'dexgw-'));
/** The certificate of the hub that claims the meeting and webinar pages (it reconnects in later tests). */
const homeHubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dexgw-home-'));

before(async () => {
  const root = path.resolve(import.meta.dirname, '..');
  // wrangler's own script under this node: the .bin shim is a shell script that Windows cannot spawn
  const bin = path.resolve(root, '../../node_modules/wrangler/bin/wrangler.js');
  // only a checkout without wrangler may skip, and it says so where it is seen; any other failure to start fails
  if (!fs.existsSync(bin)) {
    skip = 'wrangler is not installed here (npm install): the gateway was NOT tested';
    console.error(`\n*** ${skip} ***\n`);
    return;
  }
  const win = process.platform === 'win32';
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  // an inspector port of its own: wrangler's default (9229) clashes with the hub's remote tests running alongside
  const i = net.createServer();
  await new Promise<void>((r) => i.listen(0, '127.0.0.1', () => r()));
  const inspector = (i.address() as net.AddressInfo).port;
  await new Promise<void>((r) => i.close(() => r()));
  // a fresh state directory: wrong passcodes and the remembered hub start from nothing
  const child = spawn(process.execPath, [bin, 'dev', '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(inspector), '--config', path.join(root, 'wrangler.jsonc'), '--persist-to', persist, '--show-interactive-dev-session=false', '--log-level', 'info'],
    { cwd: root, detached: !win, windowsHide: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.on('error', () => { /* reported through 'exit' */ });
  // the whole tree (wrangler and its workerd): a process group here, taskkill /T on Windows
  stop = async () => { try { if (win) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } };
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('wrangler did not start in 90 s')), 90_000);
      const seen = (b: Buffer) => { if (/Ready on/.test(b.toString())) { clearTimeout(t); resolve(); } };
      child.stdout!.on('data', seen);
      child.stderr!.on('data', seen);
      child.on('exit', (code) => { clearTimeout(t); reject(new Error(`wrangler exited (${code})`)); });
    });
    child.stdout!.resume(); child.stderr!.resume();
    base = `127.0.0.1:${port}`;
  } catch (err) {
    await stop();
    throw new Error(`The gateway did not start, so nothing here was tested: ${(err as Error).message}`);
  }
});
after(async () => { await stop(); fs.rmSync(persist, { recursive: true, force: true }); fs.rmSync(homeHubDir, { recursive: true, force: true }); });

/** A hub as the gateway sees it: signs the challenge with its certificate's key, then talks control frames. */
async function fakeHub(hubId: string, keep?: string, ip?: string) {
  const dir = keep ?? fs.mkdtempSync(path.join(os.tmpdir(), 'dexgw-hub-'));
  const tls = loadOrCreateCertificate(dir, `Test hub ${hubId}`);
  const x = new X509Certificate(tls.cert);
  const ws = new WebSocket(`ws://${base}/hub/${hubId}`, ip ? { headers: { 'cf-connecting-ip': ip } } : undefined);
  const inbox: Array<Record<string, unknown>> = [];
  const waiters: Array<() => void> = [];
  ws.on('message', (raw, binary) => {
    if (binary) return;
    const m = JSON.parse(raw.toString()) as Record<string, unknown>;
    if (m.t === 'challenge') {
      const sig = crypto.sign('sha256', Buffer.from(`dexconnect-gw-hub-v1|${hubId}|${m.n}`), tls.key);
      ws.send(JSON.stringify({ t: 'auth', cert: Buffer.from(x.raw).toString('base64'), spki: x.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), sig: sig.toString('base64') }));
      return;
    }
    inbox.push(m);
    for (const w of waiters.splice(0)) w();
  });
  const next = async (t: string, pred: (m: Record<string, unknown>) => boolean = () => true, ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
      const i = inbox.findIndex((m) => m.t === t && pred(m));
      if (i >= 0) return inbox.splice(i, 1)[0];
      if (Date.now() > end) throw new Error(`hub saw no ${t} (has ${inbox.map((m) => m.t).join(', ')})`);
      await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 100); });
    }
  };
  await next('ready');
  return { ws, next, send: (m: unknown) => ws.send(JSON.stringify(m)), close: () => { ws.close(); if (!keep) fs.rmSync(dir, { recursive: true, force: true }); } };
}

function guest(meetingId: string, ip?: string) {
  const ws = new WebSocket(`ws://${base}/api/m/${meetingId}/ws`, ip ? { headers: { 'cf-connecting-ip': ip } } : undefined);
  const got: string[] = [];
  ws.on('message', (d) => got.push(d.toString()));
  const closed = new Promise<{ code: number; reason: string }>((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() })));
  const opened = new Promise<void>((r, j) => { ws.on('open', () => r()); ws.on('error', j); });
  return { ws, got, closed, opened };
}

const get = (p: string, ip = '192.0.2.1', init: RequestInit = {}) => fetch(`http://${base}${p}`, { redirect: 'manual', ...init, headers: { 'cf-connecting-ip': ip, ...(init.headers as Record<string, string> | undefined) } });

test('the meeting page: one small shell for every meeting, strict headers, assets by content, canonical addresses', async (t) => {
  if (skip) { t.skip(skip); return; }
  for (const p of ['/482-913-207', '/p12-design-review']) {
    const page = await get(p);
    assert.equal(page.status, 200, p);
    assert.match(page.headers.get('content-type')!, /text\/html/);
    const csp = page.headers.get('content-security-policy')!;
    for (const want of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", `connect-src 'self' ws://${base}`, "frame-ancestors 'none'", "base-uri 'none'"]) assert.ok(csp.includes(want), want);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|https?:\/\/(?!127)/);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.match(page.headers.get('strict-transport-security')!, /max-age=31536000/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.match(page.headers.get('permissions-policy')!, /camera=\(self\), microphone=\(self\)/);
    assert.match(page.headers.get('permissions-policy')!, /geolocation=\(\)/);
    const html = await page.text();
    assert.match(html, new RegExp(`data-ref="${p.slice(1)}"`));
    // no meeting data in the shell, and nothing from anywhere else
    assert.match(html, /<title>Dexterity Meet<\/title>/);
    assert.doesNotMatch(html, /<script>|style="|https?:\/\//);
    const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
    assert.ok(assets.length >= 4, assets.join(' '));
    for (const m of html.matchAll(/data-room-(?:js|css)="([^"]+)"/g)) assets.push(m[1]);
    for (const a of assets) {
      const r = await get(a);
      assert.equal(r.status, 200, a);
      assert.match(r.headers.get('cache-control')!, /max-age=31536000, immutable/);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    }
    const js = await (await get(assets.find((a) => /landing\.[0-9a-f]+\.js$/.test(a))!)).text();
    assert.ok(js.length < 60_000, `the landing script is small (${js.length})`);
    assert.doesNotMatch(js, /RTCPeerConnection/, 'the meeting itself loads only on Join');
    const room = html.match(/data-room-js="([^"]+)"/)![1];
    assert.match(await (await get(room)).text(), /RTCPeerConnection/);
  }
  // one address per meeting: dashes, lower case
  assert.equal((await get('/482913207')).headers.get('location'), `http://${base}/482-913-207`);
  assert.equal((await get('/P12-Design-Review')).headers.get('location'), `http://${base}/p12-design-review`);
  assert.equal((await get('/p12-design-review/')).headers.get('location'), `http://${base}/p12-design-review`);
  // old links: /m/<ID> to the clean page (the browser keeps the #passcode)
  const old = await get('/m/482913207');
  assert.equal(old.status, 301);
  assert.equal(old.headers.get('location'), `http://${base}/482-913-207`);
  // not a meeting address: nothing
  for (const p of ['/012345678', '/admin', '/api', '/ab', '/a'.repeat(70), '/x/y', '/assets/nothing.js', '/m/48291320', '/vikr%D0%B0m']) assert.equal((await get(p)).status, 404, p);
  assert.equal((await get('/482-913-207', '192.0.2.1', { method: 'POST' })).status, 405);
  assert.equal((await get('/api/m/482913207/ws')).status, 426);
  assert.equal((await get('/api/m/p12-review/ws')).status, 404, 'sockets are by meeting ID only');
});

test('webinar pages: registration, watch and survey pages; requests answered by the hub; the honeypot, form limits and registrations per address', async (t) => {
  if (skip) { t.skip(skip); return; }
  for (const [p, mode] of [['/w/482913207', 'register'], ['/w/482913207/watch', 'watch'], ['/w/482913207/survey', 'survey']]) {
    const page = await fetch(`http://${base}${p}`);
    assert.equal(page.status, 200, p);
    const csp = page.headers.get('content-security-policy')!;
    assert.match(csp, /connect-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-inline/);
    assert.match(page.headers.get('permissions-policy')!, /camera=\(\)/, 'a watch page never asks for the camera');
    const html = await page.text();
    assert.match(html, new RegExp(`data-webinar="482913207" data-mode="${mode}"`));
    assert.match(html, /src="\/assets\/webinar\.[0-9a-f]+\.js"/);
  }
  const html = await (await fetch(`http://${base}/w/482913207`)).text();
  const js = await (await fetch(`http://${base}${html.match(/src="([^"]+)"/)![1]}`)).text();
  assert.ok(js.length > 5000 && /RTCPeerConnection/.test(js) && /register/.test(js));
  assert.match((await fetch(`http://${base}${html.match(/href="(\/assets\/webinar[^"]+\.css)"/)![1]}`)).headers.get('content-type')!, /text\/css/);
  // a webinar can have a name too
  assert.match(await (await fetch(`http://${base}/w/pump-skid-webinar`)).text(), /data-webinar="pump-skid-webinar" data-mode="register"/);
  assert.equal((await fetch(`http://${base}/w/012345678`)).status, 404);
  assert.equal((await fetch(`http://${base}/w/482913207/other`)).status, 404);
  assert.equal((await fetch(`http://${base}/w/482913207/ws`)).status, 426);
  // no office connected yet: a plain answer, not a hang
  const none = await fetch(`http://${base}/w/482913207/info`);
  assert.equal(none.status, 503);
  assert.match((await none.json() as { error: string }).error, /not connected/);

  const hub = await fakeHub('a1b2c3d4e5f60718', homeHubDir);
  // the details: asked of the hub over its connection, answered with its status and body
  const info = fetch(`http://${base}/w/482913207/info`);
  const ask = await hub.next('w', (m) => m.op === 'info');
  assert.equal(ask.m, '482913207');
  assert.equal(typeof ask.ip, 'string');
  hub.send({ t: 'w-res', r: ask.r, s: 200, d: JSON.stringify({ title: 'Pump skid design review', open: true }) });
  const got = await info;
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('x-frame-options'), 'DENY');
  assert.deepEqual(await got.json(), { title: 'Pump skid design review', open: true });

  const post = (sub: string, body: unknown, type = 'application/json') => fetch(`http://${base}/w/482913207/${sub}`, { method: 'POST', headers: { 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  // the honeypot: thanked, and never passed on
  const bot = await post('register', { name: 'Bot', email: 'bot@spam.example', website: 'http://spam.example' });
  assert.equal(bot.status, 200);
  assert.deepEqual(await bot.json(), { status: 'pending', name: '' });
  await assert.rejects(hub.next('w', (m) => m.op === 'register', 800), /no w/);
  // forms the gateway does not pass on
  assert.equal((await post('register', 'name=x', 'application/x-www-form-urlencoded')).status, 415);
  assert.equal((await post('register', { name: 'x'.repeat(20_000) })).status, 413);
  assert.equal((await post('register', '[1,2]')).status, 400);
  assert.equal((await fetch(`http://${base}/w/482913207/register`)).status, 405, 'registering is a POST');
  // a registration: passed on with its answers, the hub's answer passed back
  const reg = post('register', { name: 'Dana Wright', email: 'dana@acme.example', answers: { q1: 'Acme' }, website: '' });
  const r1 = await hub.next('w', (m) => m.op === 'register');
  assert.deepEqual(r1.b, { name: 'Dana Wright', email: 'dana@acme.example', answers: { q1: 'Acme' }, website: '' });
  hub.send({ t: 'w-res', r: r1.r, s: 200, d: JSON.stringify({ status: 'approved', token: 'T'.repeat(22), name: 'Dana Wright' }) });
  assert.equal((await (await reg).json() as { status: string }).status, 'approved');
  // the hub's refusals come through as they are
  const dup = post('register', { name: 'Dana Wright', email: 'dana@acme.example' });
  const r2 = await hub.next('w', (m) => m.op === 'register');
  hub.send({ t: 'w-res', r: r2.r, s: 409, d: JSON.stringify({ error: 'This email address is registered already.' }) });
  assert.equal((await dup).status, 409);
  // five registrations an hour from one address: the sixth is refused here
  for (let i = 0; i < 3; i++) {
    const p = post('register', { name: `Person ${i}`, email: `p${i}@x.example` });
    const r = await hub.next('w', (m) => m.op === 'register');
    hub.send({ t: 'w-res', r: r.r, s: 200, d: JSON.stringify({ status: 'pending', name: `Person ${i}` }) });
    assert.equal((await p).status, 200);
  }
  const sixth = await post('register', { name: 'One too many', email: 'more@x.example' });
  assert.equal(sixth.status, 429);
  assert.match((await sixth.json() as { error: string }).error, /Too many registrations/);
  // the survey's requests
  const sv = post('survey-info', { token: 'T'.repeat(22) });
  const s1 = await hub.next('w', (m) => m.op === 'surveyInfo');
  hub.send({ t: 'w-res', r: s1.r, s: 200, d: JSON.stringify({ title: 'Pump skid design review', fields: [] }) });
  assert.equal((await sv).status, 200);
  const ans = post('answers', { token: 'T'.repeat(22), answers: { q1: 'Very' } });
  const s2 = await hub.next('w', (m) => m.op === 'survey');
  hub.send({ t: 'w-res', r: s2.r, s: 200, d: '{"ok":true}' });
  assert.equal((await ans).status, 200);
  // the watch page's socket: a guest socket, marked as a webinar's
  const ws = new WebSocket(`ws://${base}/w/482913207/ws`);
  await new Promise<void>((r, j) => { ws.on('open', () => r()); ws.on('error', j); });
  const open = await hub.next('g-open');
  assert.equal(open.m, '482913207');
  assert.equal(open.k, 'w');
  ws.send(JSON.stringify({ t: 'watch', token: 'T'.repeat(22) }));
  const up = await hub.next('g', (m) => m.g === open.g);
  assert.deepEqual(JSON.parse(String(up.d)), { t: 'watch', token: 'T'.repeat(22) });
  ws.close();
  await hub.next('g-closed', (m) => m.g === open.g);
  hub.close();
});

test('calendar feeds: /cal/<token>.ics asked of the hub as a cal frame, answered as text/calendar; bad paths and other methods refused', async (t) => {
  if (skip) { t.skip(skip); return; }
  const token = 'A'.repeat(20) + '_' + 'b'.repeat(22);
  assert.equal((await fetch(`http://${base}/cal/short.ics`)).status, 404);
  assert.equal((await fetch(`http://${base}/cal/${token}`)).status, 404, 'only .ics');
  assert.equal((await fetch(`http://${base}/cal/${token}.ics`, { method: 'POST', body: 'x' })).status, 405);
  const hub = await fakeHub('a1b2c3d4e5f60718', homeHubDir);
  const feed = fetch(`http://${base}/cal/${token}.ics`);
  const ask = await hub.next('cal');
  assert.equal(ask.k, token);
  assert.equal(typeof ask.ip, 'string');
  hub.send({ t: 'w-res', r: ask.r, s: 200, d: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', ct: 'text/calendar; charset=utf-8' });
  const got = await feed;
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('content-type'), 'text/calendar; charset=utf-8');
  assert.equal(got.headers.get('cache-control'), 'no-store');
  assert.equal(await got.text(), 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
  // the hub's refusal passes through; a type the gateway does not expect becomes plain text
  const gone = fetch(`http://${base}/cal/${token}.ics`);
  const a2 = await hub.next('cal');
  hub.send({ t: 'w-res', r: a2.r, s: 404, d: 'This calendar address does not work any more.', ct: 'text/html' });
  const g2 = await gone;
  assert.equal(g2.status, 404);
  assert.equal(g2.headers.get('content-type'), 'text/plain; charset=utf-8');
  hub.close();
});

test('a page\'s questions: passed to the hub as page.info and page.check, only allowed fields come back, limits per address', async (t) => {
  if (skip) { t.skip(skip); return; }
  const ip = '198.51.100.40';
  const hub = await fakeHub('a1b2c3d4e5f60718', homeHubDir);
  // before the passcode: what the hub allows, and nothing else even if the hub sent more
  const info = get('/api/m/p12-design-review', ip);
  const ask = await hub.next('w', (m) => m.op === 'page.info');
  assert.equal(ask.m, 'p12-design-review');
  assert.equal(ask.ip, ip);
  hub.send({ t: 'w-res', r: ask.r, s: 200, d: JSON.stringify({ found: true, id: '482913207', ref: 'p12-design-review', kind: 'scheduled', org: 'Dexterity Design Services', title: null, host: null, startAt: 1, endAt: 2, zone: 'Asia/Kolkata', repeats: false, state: 'upcoming', liveSince: null, opensAt: 0, attendees: ['Ravi'], hostEmail: 'priya@dexteritydesign.co.in', hubAddress: '192.168.1.20:47900', passcode: 'Hx7kP2qR' }) });
  const got = await info;
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('cache-control'), 'no-store');
  assert.equal(got.headers.get('x-frame-options'), 'DENY');
  const body = await got.json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ['endAt', 'found', 'host', 'id', 'kind', 'liveSince', 'opensAt', 'org', 'ref', 'repeats', 'startAt', 'state', 'title', 'zone']);
  for (const leak of ['Ravi', 'priya@', '192.168', 'Hx7kP2qR']) assert.ok(!JSON.stringify(body).includes(leak), leak);
  // nothing here: one answer, and too many of them from one address are turned away
  for (let i = 0; i < 30; i++) {
    const r = get(`/api/m/nothing-${i}`, ip);
    const a = await hub.next('w', (m) => m.op === 'page.info');
    hub.send({ t: 'w-res', r: a.r, s: 404, d: JSON.stringify({ found: false, why: 'cancelled' }) });
    const res = await r;
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { found: false });
  }
  const many = await get('/api/m/one-more', ip);
  assert.equal(many.status, 429);
  await assert.rejects(hub.next('w', (m) => m.op === 'page.info', 800), /no w/);

  // the passcode: in a POST body, as JSON; the hub's answer filtered too
  const ip2 = '198.51.100.41';
  const post = (body: string, type = 'application/json', who = ip2) => get('/api/m/p12-design-review/check', who, { method: 'POST', headers: { 'content-type': type }, body });
  assert.equal((await get('/api/m/p12-design-review/check', ip2)).status, 405);
  assert.equal((await post('passcode=Hx7kP2qR', 'application/x-www-form-urlencoded')).status, 415);
  assert.equal((await post('x'.repeat(2000))).status, 413);
  const ok = post(JSON.stringify({ passcode: 'Hx7kP2qR' }));
  const c1 = await hub.next('w', (m) => m.op === 'page.check');
  assert.deepEqual(c1.b, { passcode: 'Hx7kP2qR' });
  hub.send({ t: 'w-res', r: c1.r, s: 200, d: JSON.stringify({ ok: true, id: '482913207', ref: 'p12-design-review', kind: 'scheduled', org: 'Dexterity Design Services', title: 'P-12 design review', host: 'Priya', startAt: 1, endAt: 2, zone: 'Asia/Kolkata', repeats: true, recurrence: 'weekly', state: 'upcoming', liveSince: null, opensAt: 0, next: { startAt: 3, endAt: 4, organizer: 'x' }, followUp: 'Minutes by Friday', attendees: ['Ravi'] }) });
  const okBody = await (await ok).json() as Record<string, unknown>;
  assert.equal(okBody.title, 'P-12 design review');
  assert.deepEqual(okBody.next, { startAt: 3, endAt: 4 });
  assert.ok(!('attendees' in okBody));
  // wrong passcodes count per address, with the socket's: the fifth locks this address out
  for (let i = 0; i < 4; i++) {
    const w = post(JSON.stringify({ passcode: `Wrong${i}xx` }));
    const a = await hub.next('w', (m) => m.op === 'page.check');
    hub.send({ t: 'w-res', r: a.r, s: 403, d: JSON.stringify({ error: 'That passcode does not open a meeting at this address. Check the invitation.' }) });
    assert.equal((await w).status, 403);
  }
  // a passcode that cannot be one is refused here, and counts
  assert.equal((await post(JSON.stringify({ passcode: '<script>' }))).status, 403);
  const locked = await post(JSON.stringify({ passcode: 'Hx7kP2qR' }));
  assert.equal(locked.status, 429);
  assert.match((await locked.json() as { error: string }).error, /wrong passcodes/);
  await assert.rejects(hub.next('w', (m) => m.op === 'page.check', 800), /no w/);
  // and the meeting socket from that address is refused too
  const g = guest('482913207', ip2);
  assert.equal((await g.closed).code, 4429);
  hub.close();
});

test('guest frames: relayed to the hub and back; passcodes refused by the hub count per address; the hub leaving drops guests', async (t) => {
  if (skip) { t.skip(skip); return; }
  // before any hub has connected, meeting sockets have nowhere to go
  const early = guest('482913207');
  assert.equal((await early.closed).code, 4404);

  const hub = await fakeHub('a1b2c3d4e5f60718', homeHubDir);
  const g = guest('482913207');
  await g.opened;
  const open = await hub.next('g-open');
  assert.equal(open.m, '482913207');
  assert.equal(typeof open.g, 'number');
  assert.ok(typeof open.ip === 'string');
  // guest -> hub: the frame as it was sent, tagged with the guest
  g.ws.send(JSON.stringify({ t: 'join', name: 'Dana', passcode: 'Hx7kP2qR' }));
  const up = await hub.next('g', (m) => m.g === open.g);
  assert.deepEqual(JSON.parse(String(up.d)), { t: 'join', name: 'Dana', passcode: 'Hx7kP2qR' });
  // hub -> guest
  hub.send({ t: 'g', g: open.g, d: JSON.stringify({ t: 'lobby', meetingId: '482-913-207', title: 'Review', host: 'Priya' }) });
  for (let i = 0; i < 50 && !g.got.length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(JSON.parse(g.got[0]), { t: 'lobby', meetingId: '482-913-207', title: 'Review', host: 'Priya' });
  // the guest leaves: the hub is told
  g.ws.close();
  await hub.next('g-closed', (m) => m.g === open.g);
  // a binary frame is not a guest frame
  const bin = guest('482913207');
  await bin.opened;
  await hub.next('g-open');
  bin.ws.send(Buffer.from([1, 2, 3]));
  assert.equal((await bin.closed).code, 1003);

  // a guest waiting in a lobby while the rest happens
  const stay = guest('482913207');
  await stay.opened;
  await hub.next('g-open');

  // five wrong passcodes from one address: the sixth try is refused at the gateway, never reaching the hub
  for (let i = 0; i < 5; i++) {
    const w = guest('482913207');
    await w.opened;
    const o = await hub.next('g-open');
    hub.send({ t: 'g-close', g: o.g, code: 4403, reason: 'The passcode is wrong' });
    const c = await w.closed;
    assert.equal(c.code, 4403);
    assert.equal(c.reason, 'The passcode is wrong');
  }
  const blocked = guest('482913207');
  const c = await blocked.closed;
  assert.equal(c.code, 4429);
  assert.match(c.reason, /wrong passcodes/);
  await assert.rejects(hub.next('g-open', () => true, 1500), /no g-open/);

  // the hub goes: guests are dropped with it
  hub.close();
  assert.equal((await stay.closed).code, 4404);
});

test('connections are limited per address; a second hub cannot take over the meeting pages', async (t) => {
  if (skip) { t.skip(skip); return; }
  // the first hub claimed /m/ in the previous test; this one (another certificate) cannot
  const other = await fakeHub('ffeeddccbbaa9988');
  const g = guest('555666777');
  // refused by the address limit from the previous test, or routed to the first (now gone) hub: never to this one
  const res = await g.closed;
  assert.ok([4404, 4429].includes(res.code), String(res.code));
  await assert.rejects(other.next('g-open', () => true, 1500), /no g-open/);
  other.close();
  // the device route has its own limit of 40 connections a minute per address
  let refused = 0;
  for (let i = 0; i < 45; i++) {
    const ws = new WebSocket(`ws://${base}/c/a1b2c3d4e5f60718`);
    const code = await new Promise<number>((r) => { ws.on('close', (cd) => r(cd)); ws.on('error', () => r(0)); });
    if (code === 4429) refused++;
  }
  assert.ok(refused >= 4, `refused ${refused}`);
});

/** Open /join with a code in its fragment, as a browser does: what is shown, and where it leads. */
async function openJoin(hash: string): Promise<Joined> {
  const r = await fetch(`http://${base}/join`, { redirect: 'manual' });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  const raw = await r.text();
  return runJoin(raw, hash);
}
const FP1 = Array.from({ length: 32 }, () => 'AB').join(':');
const office = { url: 'https://gw.example.workers.dev', hubId: 'hub1234567', fp: FP1, name: 'Büro Ω' };
const guestCode = setupCode({ ...office, invite: 'DEX-ABCDE-FGH23' });
const staffCode = setupCode(office);

test('/join before the office has a browser page: a guest is told so and whom to ask, never to install; staff keep their page', async (t) => {
  if (skip) return t.skip(skip);
  const g = await openJoin(`#${guestCode}`);
  assert.equal(g.to, null);
  assert.match(g.shown, /invited as a guest/i);
  assert.match(g.shown, /nothing to install/i);
  assert.match(g.shown, /person who invited you/i);
  assert.doesNotMatch(g.shown, /Install Dexterity Connect|Download the app|releases\/latest|Open Dexterity Connect/);
  const s = await openJoin(`#${staffCode}`);
  assert.match(s.shown, /Install Dexterity Connect, then open it with this code/);
  assert.match(s.shown, /Download the app/);
  assert.equal(s.open, `dexconnect://remote?code=${staffCode}`);
  for (const bad of ['', '#hello', '#DXC1-notacode']) {
    const b = await openJoin(bad);
    assert.equal(b.to, null);
    assert.doesNotMatch(b.shown, /install|download/i, 'without a readable code it may be a guest: nobody is told to install');
    assert.match(b.shown, /ask the person who sent it/i);
  }
  const app = await (await fetch(`http://${base}/app/`)).text();
  assert.match(app, /invited as a guest/i, 'the page before the site exists speaks to guests too');
  assert.doesNotMatch(app, /install Dexterity|download/i);
});

test('the meeting site: once the hub names it, pages live only there; the gateway\'s own address redirects and answers no questions', async (t) => {
  if (skip) { t.skip(skip); return; }
  const port = base.split(':')[1];
  const site = `http://localhost:${port}`;
  const hub = await fakeHub('a1b2c3d4e5f60718', homeHubDir, '192.0.2.60');
  hub.send({ t: 'site', url: site });
  await new Promise((r) => setTimeout(r, 400));
  // the gateway's own address (127.0.0.1 here): pages and old links go to the site
  const r1 = await get('/482-913-207', '192.0.2.50');
  assert.equal(r1.status, 301);
  assert.equal(r1.headers.get('location'), `${site}/482-913-207`);
  assert.equal((await get('/m/482913207', '192.0.2.50')).headers.get('location'), `${site}/482-913-207`);
  assert.equal((await get('/w/482913207/watch', '192.0.2.50')).headers.get('location'), `${site}/w/482913207/watch`);
  assert.equal((await get('/api/m/482-913-207', '192.0.2.50')).status, 404, 'no meeting questions on the gateway\'s address');
  // the site's address: served, and its CSP names only the site
  const page = await fetch(`${site}/482-913-207`, { redirect: 'manual' });
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy')!, new RegExp(`connect-src 'self' ws://localhost:${port};`));
  assert.match(await (await fetch(`${site}/`)).text(), /data-ref=""/, 'the site\'s front page');
  // another hub cannot move the site
  const other = await fakeHub('ffeeddccbbaa9977', undefined, '192.0.2.61');
  other.send({ t: 'site', url: 'https://evil.example' });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await get('/482-913-207', '192.0.2.50')).headers.get('location'), `${site}/482-913-207`);
  other.close();
  // the hub clears it: the gateway serves the pages again
  hub.send({ t: 'site', url: null });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await get('/482-913-207', '192.0.2.50')).status, 200);
  hub.close();
});

test('the iPhone app: /app/ on the gateway leads to the meeting site (the code stays in the #fragment); before the site exists, a page says what to do', async (t) => {
  if (skip) { t.skip(skip); return; }
  const port = base.split(':')[1];
  const site = `http://localhost:${port}`;
  const hub = await fakeHub('a1b2c3d4e5f60718', homeHubDir, '192.0.2.70');
  hub.send({ t: 'site', url: null });
  await new Promise((r) => setTimeout(r, 400));
  const none = await get('/app/', '192.0.2.71');
  assert.equal(none.status, 503);
  assert.match(none.headers.get('content-security-policy')!, /default-src 'none'/);
  assert.match(await none.text(), /Set up with Cloudflare/);
  hub.send({ t: 'site', url: site });
  await new Promise((r) => setTimeout(r, 400));
  // a guest's code on /join leads to the browser page, with the code still in the fragment; staff stay
  assert.equal((await openJoin(`#${guestCode}`)).to, `${site}/app/#${guestCode}`);
  const staff = await openJoin(`#${staffCode}`);
  assert.equal(staff.to, null);
  assert.match(staff.shown, /Install Dexterity Connect/);
  const to = await get('/app/', '192.0.2.71');
  assert.equal(to.status, 302, 'not permanent: the site\'s address can change');
  assert.equal(to.headers.get('location'), `${site}/app/`);
  assert.equal((await get('/app', '192.0.2.71')).headers.get('location'), `${site}/app/`);
  assert.equal((await get('/app/sw.js', '192.0.2.71')).headers.get('location'), `${site}/app/sw.js`);
  assert.equal((await get('/app/', '192.0.2.71', { method: 'POST' })).status, 405);
  // on the site's own address the Pages front door serves the app; what reaches the gateway there is not a file it has
  assert.equal((await fetch(`${site}/app/nothing.js`, { redirect: 'manual' })).status, 404);
  // "app" is never a meeting's name
  assert.notEqual((await get('/app', '192.0.2.71')).headers.get('location'), `${site}/app`);
  hub.send({ t: 'site', url: null });
  await new Promise((r) => setTimeout(r, 300));
  hub.close();
});

test('Dexterity VPN: only while the hub says so; text and binary frames unchanged both ways; address and country from Cloudflare; limits', async (t) => {
  if (skip) { t.skip(skip); return; }
  const id = 'b7c6d5e4f3a29180';
  const pc = (ip = '198.51.100.7', headers: Record<string, string> = {}) => {
    const ws = new WebSocket(`ws://${base}/vpn/${id}`, { headers: { 'cf-connecting-ip': ip, ...headers } });
    const got: Array<{ binary: boolean; data: Buffer }> = [];
    ws.on('message', (d, binary) => got.push({ binary, data: d as Buffer }));
    ws.on('error', () => { /* the close says why */ });
    const closed = new Promise<{ code: number; reason: string }>((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() })));
    return { ws, got, closed, opened: new Promise<void>((r) => ws.on('open', () => r())) };
  };
  const wait = async (what: string, ok: () => boolean) => { for (let i = 0; i < 100; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`waited for ${what}`); };
  const tagged = (sid: number, type: number, body: Buffer) => { const h = Buffer.alloc(5); h.writeUInt32BE(sid, 0); h[4] = type; return Buffer.concat([h, body]); };

  assert.equal((await get(`/vpn/${id}`)).status, 426, 'not a page');
  assert.match((await pc().closed).reason, /hub is not connected/);

  const hub = await fakeHub(id);
  const frames: Buffer[] = [];
  hub.ws.on('message', (d, binary) => { if (binary) frames.push(d as Buffer); });
  // a hub that has not switched it on (or is older than this) is never asked
  const before = await pc().closed;
  assert.equal(before.code, 4404);
  assert.match(before.reason, /not switched on/);

  hub.send({ t: 'vpn', on: true });
  assert.equal((await hub.next('vpn')).on, true, 'the hub learns that this gateway has the route');

  // what the PC claims about itself is not passed on
  const a = pc('198.51.100.7', { 'x-forwarded-for': '10.0.0.1', 'x-dexvpn-country': 'ZZ' });
  await a.opened;
  const open = await hub.next('v-open');
  assert.equal(open.ip, '198.51.100.7');
  assert.notEqual(open.country, 'ZZ');
  assert.deepEqual(Object.keys(open).sort(), ['country', 'ip', 's', 't']);
  const sid = open.s as number;

  const packet = Buffer.from([0, 255, 1, 0, 128, 7]);
  a.ws.send('{"t":"hello","name":"Asha – laptop"}');
  a.ws.send(packet);
  await wait('two frames at the hub', () => frames.length === 2);
  assert.deepEqual(frames[0], tagged(sid, 0, Buffer.from('{"t":"hello","name":"Asha – laptop"}')));
  assert.deepEqual(frames[1], tagged(sid, 1, packet));
  hub.ws.send(tagged(sid, 0, Buffer.from('{"t":"welcome","name":"Žofia"}')));
  hub.ws.send(tagged(sid, 1, packet));
  hub.ws.send(tagged(sid, 1, Buffer.alloc(0)));
  await wait('three frames at the PC', () => a.got.length === 3);
  assert.deepEqual(a.got.map((g) => g.binary), [false, true, true]);
  assert.equal(a.got[0].data.toString(), '{"t":"welcome","name":"Žofia"}');
  assert.deepEqual(a.got[1].data, packet);

  // the hub closes one PC; a PC that leaves is reported
  hub.send({ t: 'close', s: sid, code: 4000, reason: 'The VPN closed the connection' });
  assert.deepEqual(await a.closed, { code: 4000, reason: 'The VPN closed the connection' });
  const b = pc();
  await b.opened;
  const second = await hub.next('v-open');
  b.ws.close();
  await hub.next('closed', (m) => m.s === second.s);

  // too large a frame ends that connection only
  const big = pc();
  const other = pc();
  await Promise.all([big.opened, other.opened]);
  big.ws.send(Buffer.alloc(64 * 1024 + 1));
  assert.equal((await big.closed).code, 1009);
  assert.equal(other.ws.readyState, WebSocket.OPEN);

  // switched off: whoever is connected is dropped, and nobody new gets in
  hub.send({ t: 'vpn', on: false });
  assert.equal((await other.closed).code, 4404);
  assert.match((await pc().closed).reason, /not switched on/);

  // connections a minute per address; another address is not affected
  hub.send({ t: 'vpn', on: true });
  await hub.next('vpn', (m) => m.on === true);
  const many = Array.from({ length: 21 }, () => pc('198.51.100.99'));
  await Promise.all(many.map((m) => m.opened));
  assert.equal((await Promise.race(many.map((m) => m.closed))).code, 4429);
  const fine = pc('198.51.100.100');
  await fine.opened;
  // the hub leaving drops the PCs that are connected
  hub.close();
  assert.equal((await fine.closed).code, 4404);
});
