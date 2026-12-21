// What a guest sees once they are in: a walk through the lenses, menus, the command list and Preferences
// in a computer's browser, opened from the invite's link. Nothing the hub refuses a guest is offered, and
// nothing says iPhone to someone on a computer. The owner's app is not changed by any of it
// (test/guest-screens.test.ts has the lists).
//
//   npm run build -w @dex/web && POL1_ISOLATED=1 node apps/desktop/e2e/guest-screens.mts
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
const DIST = path.resolve(process.env.WEB_DIST ?? path.join(ROOT, 'apps/web/dist'));
if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('Build the web app first: npm run build -w @dex/web');
const step = (s: string) => console.log(`· ${s}`);
const free = async () => { const s = net.createServer(); await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r())); const p = (s.address() as net.AddressInfo).port; await new Promise<void>((r) => s.close(() => r())); return p; };
const until = async (what: string, fn: () => Promise<boolean>, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return; await sleep(200); } throw new Error(`timed out: ${what}`); };

// ---- the gateway Worker, locally
const gwPort = await free();
const gw = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--ip', '127.0.0.1', '--port', String(gwPort), '--show-interactive-dev-session=false',
  '--persist-to', fs.mkdtempSync(path.join(OUT, 'gw-guestscreens-'))],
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

const { hub, owner } = await startOffice('guestscreens');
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
const wrong: string[] = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const g = await ctx.newPage();
  g.on('pageerror', (e) => { wrong.push(`page error: ${e.message}`); });
  await g.goto(link);
  await g.locator('.onboard form').waitFor({ timeout: 30000 });
  await g.locator('#display-name').fill('Ana Pereira');
  await g.getByRole('button', { name: 'Join as a guest', exact: true }).click();
  await g.locator('.frame').waitFor({ timeout: 45000 });
  await sleep(1500);
  const text = async (sel = 'body') => (await g.locator(sel).first().innerText()).replace(/\s+/g, ' ');
  // the guest's first screen, if it is open
  for (let i = 0; i < 4 && await g.locator('.scrim').count(); i++) { await g.locator('.scrim button.primary, .scrim .dialog-actions button').last().click().catch(() => {}); await sleep(400); }
  const never = async (where: string, sel: string, words: RegExp) => {
    const said = await text(sel);
    const hit = said.match(new RegExp(words.source, 'i')); // headings are drawn in capitals
    step(`${where}: ${hit ? `SHOWS "${hit[0]}"` : 'ok'}`);
    if (hit) wrong.push(`${where}: "${hit[0]}"`);
  };
  const lens = async (name: string) => { await g.locator('.lens-bar .lens', { hasText: name }).first().click(); await sleep(900); };

  await never('lens bar', '.lens-bar', /Notices/);
  await lens('Pulse');
  await never('Pulse', '.frame', /Day log|Office drawing|Open the drawing/i);
  await lens('Directory');
  await never('Directory', '.directory', /Org chart|Departments|Left the office/);
  await g.locator('.card.person').filter({ hasNotText: 'Ana Pereira' }).first().click(); await sleep(400);
  await never('a profile card', '.profile-panel', /See in the org chart/);
  await lens('Desk');
  await never('Desk', '.frame', /\bBots\b|Timesheet/);
  await lens('Meet');
  await never('Meet', '.view.meet', /Office memory|Search all decisions|Open link|\bSchedule\b|personal room/);
  await lens('Calendar');
  await never('Calendar', '.frame', /New meeting/);

  await lens('Spaces');
  await g.locator('.sb-row, .sb-item, [role=option]', { hasText: 'Pipe rack north' }).first().click().catch(() => g.getByText('Pipe rack north').first().click());
  await g.locator('.dock textarea, .pane textarea').first().waitFor({ timeout: 10000 });
  const dock = await g.locator('.pane').first().evaluate((el) => [...el.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.title ?? b.innerText).join(' | '));
  const hit = dock.match(/Attach|voice note/i);
  step(`the Dock: ${hit ? `SHOWS "${hit[0]}"` : 'ok'}`);
  if (hit) wrong.push(`the Dock: "${hit[0]}"`);
  const box = g.locator('.pane textarea').first();
  await box.fill('/'); await sleep(700);
  await never('slash list', '.pane', /\/(meet|startday|got|nib|action|leave)\b/);
  await box.fill('/startday'); await box.press('Escape'); await box.press('Enter'); await sleep(700);
  await box.fill('');
  const insert = g.locator('.pane button[aria-label*="Insert"], .pane button[title*="Insert"], .pane button[title*="Add"]').first();
  { await insert.click(); await sleep(400); assert.match(await text(), /Whiteboard/, 'the Insert menu is open'); await never('Insert menu', 'body', /Video message|Screen recording|Scan a document|\bForm\b/); await g.keyboard.press('Escape'); }

  await g.keyboard.press('Control+k'); await sleep(500);
  if (!await g.locator('.palette').count()) await g.getByLabel(/Go to a person/).first().click();
  await g.locator('.palette input').fill('help'); await sleep(500);
  await never('command list, "help"', '.palette-list', /ask IT for help/);
  await g.locator('.palette input').fill('space'); await sleep(500);
  await never('command list, "space"', '.palette-list', /Create a Space/);
  await g.keyboard.press('Escape'); await sleep(300);
  await g.keyboard.press('Control+,'); await sleep(1500);
  const prefs = await text('body');
  assert.match(prefs, /Your devices/i, 'Preferences are open');
  await never('Preferences', 'body', /Add my phone|Add my laptop|pairing code|drive letters|Network drives/i);
  await never('Preferences, the device wording', 'body', /iPhone|iPad|Safari|Apple/);
  if (!/In this browser/i.test(prefs)) wrong.push('Preferences: the notifications section does not speak of the browser');
  assert.deepEqual(wrong, []);
  console.log('GUEST SCREENS E2E PASSED');
} catch (e) {
  failed = true;
  console.error('FAILED guest-screens:', (e as Error).stack ?? e);
} finally {
  await browser.close().catch(() => {});
  owner.disconnect();
  await hub.stop().catch(() => {});
  site.close();
  killTree(gw.pid);
  process.exit(failed ? 1 : 0);
}
