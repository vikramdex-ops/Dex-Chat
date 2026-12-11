// A guest's browser link, end to end, on a network that drops connections. The office invites a
// client to a Space; the client opens the browser link (<gateway>/app/#DXC1-…) on a computer. The
// first page is the guest's own ("Join as a guest", no iPhone guide, no "an administrator approves"),
// and the invite must reach the hub even when the first try to reach the office fails and the page
// is opened again before it got through (as on a network that resets connections, where people
// reload a page that sits on "Connecting…"). The client must come in as the guest of that invite,
// never as a staff device waiting in the approval queue.
//
//   npm run build -w @dex/web && POL1_ISOLATED=1 node apps/desktop/e2e/guest-link.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pw from 'playwright-core';
import { appHeaders } from '../../../apps/meet-site/src/app-headers.ts';
import { OUT, killTree, sleep, startOffice } from './harness.mts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DIST = path.join(ROOT, 'apps/web/dist');
if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('Build the web app first: npm run build -w @dex/web');
const step = (s: string) => console.log(`· ${s}`);
const free = async () => { const s = net.createServer(); await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r())); const p = (s.address() as net.AddressInfo).port; await new Promise<void>((r) => s.close(() => r())); return p; };
const until = async (what: string, fn: () => Promise<boolean>, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return; await sleep(200); } throw new Error(`timed out: ${what}`); };

// ---- the gateway Worker, locally
const gwPort = await free();
const gw = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--ip', '127.0.0.1', '--port', String(gwPort), '--show-interactive-dev-session=false',
  '--persist-to', fs.mkdtempSync(path.join(OUT, 'gw-guestlink-'))],
  { cwd: path.join(ROOT, 'apps/gateway'), detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise<void>((res, rej) => {
  const t = setTimeout(() => rej(new Error('wrangler did not start')), 120_000);
  const on = (b: Buffer) => { if (/Ready on/.test(b.toString())) { clearTimeout(t); res(); } };
  gw.stdout!.on('data', on); gw.stderr!.on('data', on);
});
gw.stdout!.resume(); gw.stderr!.resume();
const gwUrl = `http://127.0.0.1:${gwPort}`;

// ---- the meeting site's copy of the web app
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const sitePort = await free();
const site = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${sitePort}`);
  if (url.pathname === '/app') { res.writeHead(301, { location: '/app/' }).end(); return; }
  const rel = url.pathname === '/app/' ? 'index.html' : decodeURIComponent(url.pathname.replace(/^\/app\//, ''));
  const file = path.join(DIST, rel);
  if (!url.pathname.startsWith('/app/') || !file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404).end('Not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', ...appHeaders(url.pathname === '/app/' ? '/app/' : url.pathname, `http://127.0.0.1:${sitePort}`) });
  fs.createReadStream(file).pipe(res);
});
await new Promise<void>((r) => site.listen(sitePort, '127.0.0.1', () => r()));
const siteUrl = `http://127.0.0.1:${sitePort}`;

const { hub, owner } = await startOffice('guestlink');
// the harness approves every waiting device; here a waiting device is the failure, so nobody approves
(owner as any).listeners.get('event')?.clear();
await owner.request('admin.remote.set', { url: gwUrl, enabled: true, siteUrl });
await until('the hub reaches the gateway', async () => (await owner.request('admin.remote.get')).status.connected);
const space = (await owner.request('conv.create', { kind: 'space', name: 'Pipe rack north' })) as any;
const inv = await owner.request('admin.guests.invite', { spaceIds: [space.id], accessDays: 7, validDays: 7, uses: 1 });
const link = inv.outside?.link;
assert.ok(link?.startsWith(`${gwUrl}/app/#DXC1-`), `a browser link: ${String(link).slice(0, 60)}`);
step(`invite ${inv.code.slice(0, 4)}…, link ${link.slice(0, 40)}…`);

const browser = await pw.chromium.launch();
let failed = false;
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const g = await ctx.newPage();
  g.on('pageerror', (e) => console.log('[guest pageerror]', e.message));
  await g.goto(link);
  assert.ok(g.url().startsWith(`${siteUrl}/app/`), 'the gateway sends the browser to the web app');
  await g.locator('.onboard form').waitFor({ timeout: 30000 });
  const first = (await g.locator('.onboard').innerText()).replace(/\s+/g, ' ');
  step(`first page: ${first.slice(0, 200)}`);
  assert.doesNotMatch(first, /This is the iPhone app|Use it in this browser/, 'a computer is not shown the iPhone guide');
  assert.doesNotMatch(first, /Pair this|administrator approves/, 'a guest is not asked to pair a phone or wait for an administrator');
  assert.match(first, /Join as a guest/);
  // a computer's browser is spoken to as a computer: no iPhone, no Safari
  assert.doesNotMatch(first, /iPhone|Safari/, 'the guest page on a computer says nothing about an iPhone or Safari');
  assert.doesNotMatch(first, /install|download/i, 'nothing to install');
  // the service worker keeps the page openable offline, as it does for anyone who comes back
  await until('the app shell is cached', () => g.evaluate(async () => !!(await navigator.serviceWorker?.getRegistration())?.active), 20000);

  // the first try does not get through, and the page is opened again before it does
  await g.locator('#display-name').fill('Ana Pereira');
  await ctx.setOffline(true);
  await g.getByRole('button', { name: 'Join as a guest', exact: true }).click();
  await sleep(2500);
  step(`after Join, offline: ${(await g.locator('.onboard').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120)}`);
  await g.reload();
  await g.locator('.onboard, .frame').first().waitFor({ timeout: 30000 });
  await sleep(1500);
  const offline = (await g.locator('body').innerText()).replace(/\s+/g, ' ');
  step(`reloaded while offline: ${offline.slice(0, 200)}`);
  assert.doesNotMatch(offline, /iPhone|Safari/, 'offline, the page on a computer says nothing about an iPhone or Safari');
  await ctx.setOffline(false);
  await g.evaluate(() => window.dispatchEvent(new Event('online')));

  await until('the browser reaches the hub', async () => (await owner.request('admin.devices')).some((d) => d.displayName === 'Ana Pereira'), 45000);
  const dev = (await owner.request('admin.devices')).find((d) => d.displayName === 'Ana Pereira')!;
  step(`hub sees ${dev.account} · ${dev.hostname}: ${dev.status}`);
  assert.equal(dev.status, 'approved', 'the invite approved the browser at once (not in the approval queue)');
  const guests = await owner.request('admin.guests.list');
  assert.ok(guests.some((x) => x.user.id === dev.userId), 'the browser came in as a guest');
  const used = (await owner.request('admin.guests.invites')).find((i) => i.id === inv.id) as any;
  assert.equal(used?.uses, 1, 'the invite shows 1 of 1 used');
  step(`invite: ${used.uses} of ${used.maxUses} used`);
  await g.locator('.frame').waitFor({ timeout: 30000 });
  const convs = (await g.evaluate(() => (window as any).dex.request('conv.list'))) as any[];
  assert.deepEqual(convs.map((c) => c.name), ['Pipe rack north']);
  step('the guest is in, in the Space of the invite only');
  await ctx.close();

  // the same link on an iPhone, in Safari: the Home Screen guide speaks to a guest, not to staff pairing a phone
  const ictx = await browser.newContext({ ...pw.devices['iPhone 13'] });
  const ip = await ictx.newPage();
  await ip.goto(link);
  await ip.locator('.wa-guide').waitFor({ timeout: 30000 });
  const guide = (await ip.locator('.wa-guide').innerText()).replace(/\s+/g, ' ');
  step(`iPhone guide: ${guide.slice(0, 160)}`);
  assert.match(guide, /Copy your invite code/, 'the iPhone guide asks a guest to copy the invite code');
  assert.match(guide, /You join as a guest/);
  assert.doesNotMatch(guide, /pairing code|signed in as yourself/i, 'no staff pairing wording for a guest');
  await ictx.close();
  console.log('GUEST LINK E2E PASSED');
} catch (e) {
  failed = true;
  console.error('FAILED guest-link:', (e as Error).stack ?? e);
} finally {
  await browser.close().catch(() => {});
  owner.disconnect();
  await hub.stop().catch(() => {});
  site.close();
  killTree(gw.pid);
  process.exit(failed ? 1 : 0);
}
