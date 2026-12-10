// Group details and guests, end to end. Priya (the app) makes a group, edits its details from the
// "..." menu (name, description, project number), adds Ravi, makes him an admin and takes that
// back, and invites a client. The client joins from a browser with the link (the web app, through
// the gateway Worker in Cloudflare's local runtime), both write, the client is badged CLIENT and
// sees nobody else; then Priya ends their access and removes Ravi.
//
//   npm run build -w @dex/web && npm run build -w @dex/desktop && POL1_ISOLATED=1 node apps/desktop/e2e/groups.mts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pw from 'playwright-core';
import { createIdentity } from '../../../packages/core/src/index.ts';
import { HubClient } from '../../../packages/core/src/hub-client.ts';
import { appHeaders } from '../../../apps/meet-site/src/app-headers.ts';
import { OUT, killTree, launch, sleep, startOffice } from './harness.mts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DIST = path.join(ROOT, 'apps/web/dist');
if (!fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('Build the web app first: npm run build -w @dex/web');
const step = (s: string) => console.log(`· ${s}`);
const free = async () => { const s = net.createServer(); await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r())); const p = (s.address() as net.AddressInfo).port; await new Promise<void>((r) => s.close(() => r())); return p; };
const until = async (what: string, fn: () => Promise<boolean>, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return; await sleep(200); } throw new Error(`timed out: ${what}`); };

// ---- the gateway Worker, locally
const gwPort = await free();
const gw = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--ip', '127.0.0.1', '--port', String(gwPort), '--show-interactive-dev-session=false',
  // its own state: the gateway keeps to the first hub that named a meeting site, and every run here is a new hub
  '--persist-to', fs.mkdtempSync(path.join(OUT, 'gw-groups-'))],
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

const { hub, owner } = await startOffice('groups');
await owner.request('admin.remote.set', { url: gwUrl, enabled: true, siteUrl });
await until('the hub reaches the gateway', async () => (await owner.request('admin.remote.get')).status.connected);

// Ravi, a colleague (scripted)
const ravi = new HubClient({ identity: createIdentity(), account: { username: 'ravi', domain: 'DEX', displayName: 'Ravi Kumar', hostname: 'RAVI-PC' } });
ravi.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
await new Promise<void>((r) => { const on = (s: { kind: string }) => { if (s.kind === 'ready') { ravi.off('state', on); r(); } }; ravi.on('state', on); });

const a = await launch('priya', 'Priya Raman', { width: 1360, height: 900 });
const p = a.page;
const req = (op: string, data?: unknown) => p.evaluate(([o, d]: [string, unknown]) => (window as any).dex.request(o, d), [op, data] as [string, unknown]);
const conv = async (id: string) => ((await req('conv.list')) as any[]).find((c) => c.id === id);
const dialog = p.locator('.group-details');
const browser = await pw.chromium.launch();
let failed = false;

try {
  // ------------------------------------------------------------ a group, and its details
  const made: any = await req('conv.create', { kind: 'space', name: 'Pipe rack', private: true, members: [] });
  await p.evaluate((id: string) => window.dispatchEvent(new CustomEvent('dex-open', { detail: id })), made.id);
  await p.locator('.pane-head .head-more').click({ timeout: 15000 });
  const items = (await p.locator('.head-menu [role="menuitem"]').allInnerTexts()).map((t) => t.trim());
  step(`"..." menu: ${items.join(' | ')}`);
  assert.ok(items.includes('Group details…'), 'Group details is in the menu');
  assert.ok(items.includes('Invite a guest…'), 'Invite a guest is in the menu');
  await p.getByRole('menuitem', { name: 'Group details…' }).click();
  await dialog.waitFor({ timeout: 8000 });
  step(`Group details opens: ${(await dialog.locator('.group-facts').innerText()).replace(/\s+/g, ' ')}`);

  await p.locator('#gd-name').fill('Pipe rack north');
  await p.locator('#gd-topic').fill('Rack between units 3 and 4');
  await p.locator('#gd-job').fill('p-12513');
  await p.getByRole('button', { name: 'Save details', exact: true }).click();
  await until('the details are saved', async () => (await conv(made.id)).name === 'Pipe rack north');
  const saved = await conv(made.id);
  assert.equal(saved.topic, 'P-12513 · Rack between units 3 and 4');
  await until('it is a project group now', async () => /Project group/.test(await dialog.locator('.group-facts').innerText()));
  step(`edited: "${saved.name}", "${saved.topic}" -> ${(await dialog.locator('.group-facts').innerText()).replace(/\s+/g, ' ')}`);

  // ------------------------------------------------------------ add, make admin, take it back
  await dialog.getByRole('button', { name: 'Add people', exact: true }).click();
  await dialog.locator('.picker-row', { hasText: 'Ravi Kumar' }).click();
  await dialog.getByRole('button', { name: /^Add \(1\)/ }).click();
  const raviRow = dialog.locator('.group-people .member-row', { hasText: 'Ravi Kumar' });
  await raviRow.waitFor({ timeout: 8000 });
  await raviRow.getByRole('button', { name: 'Make admin', exact: true }).click();
  await until('Ravi is an admin', async () => /Admin/i.test(await raviRow.locator('.role-chip').innerText()));
  assert.deepEqual((await conv(made.id)).moderators, [ravi.session!.me.id]);
  step(`Ravi added and made an admin: ${(await raviRow.innerText()).replace(/\s+/g, ' ')}`);
  // an admin may rename; a plain member may not (the hub decides, whatever the app shows)
  await ravi.request('conv.update', { convId: made.id, topic: 'P-12513 · Rack between units 3 and 4, north side' });
  await raviRow.getByRole('button', { name: 'Remove admin', exact: true }).click();
  await until('Ravi is a member again', async () => (await conv(made.id)).moderators.length === 0);
  await assert.rejects(ravi.request('conv.update', { convId: made.id, name: 'Ravi was here' }), /moderator|administrator/);
  await assert.rejects(ravi.request('conv.archive', { convId: made.id, archived: true }), /owner/);
  step('Ravi demoted: the hub refuses his rename and his archive');
  // owner's settings
  await dialog.getByRole('button', { name: 'Owner and admins add people', exact: true }).click();
  await until('only admins add people', async () => (await conv(made.id)).addPolicy === 'moderators');
  await assert.rejects(ravi.request('conv.addMembers', { convId: made.id, userIds: [owner.session!.me.id] }), /owner and admins/);
  step('"Owner and admins add people": the hub refuses a member who adds someone');

  // ------------------------------------------------------------ invite a client
  // not allowed yet (the office's policy is off, Priya is not an administrator): the dialog says who can
  await dialog.getByRole('button', { name: 'Invite a guest', exact: true }).click();
  const no = p.locator('.dialog', { hasText: 'has not turned on guest invites' }).last();
  await no.waitFor({ timeout: 8000 });
  step(`policy off: ${(await no.innerText()).replace(/\s+/g, ' ').slice(0, 330)}`);
  await no.getByRole('button', { name: 'Close', exact: true }).last().click();
  await owner.request('admin.policy.set', { spaceGuestInvites: true });
  await until('the app knows guests may be invited', async () => { await dialog.getByRole('button', { name: 'Invite a guest', exact: true }).click(); if (await p.locator('#guest-name').count()) return true; await p.keyboard.press('Escape'); return false; });
  await p.locator('#guest-name').fill('Ana Pereira');
  await p.locator('#guest-company').fill('ClientCo');
  await p.locator('#guest-email').fill('ana@clientco.example');
  await p.getByRole('button', { name: 'Create invite', exact: true }).click();
  await p.locator('.guest-code .code.big').waitFor({ timeout: 8000 });
  const code = (await p.locator('.guest-code .code.big').innerText()).trim();
  const link = (await p.locator('.guest-code .guest-link').first().innerText()).trim();
  const mail = await p.locator('a.btn[href^="mailto:"]').getAttribute('href');
  assert.match(code, /^DEX-[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  assert.ok(link.startsWith(`${gwUrl}/app/#DXC1-`), `a browser link: ${link.slice(0, 60)}`);
  assert.ok(mail?.startsWith('mailto:ana%40clientco.example?subject='), 'Write an email is addressed to the guest');
  step(`invite made: code ${code.slice(0, 4)}…, link ${link.slice(0, 40)}…, mailto to ana@clientco.example`);
  step(`invitation text:\n${(await p.locator('.guest-invitation').innerText()).split('\n').map((l) => `    ${l.slice(0, 110)}`).join('\n')}`);
  await p.keyboard.press('Escape');
  await until('the open invite is listed', async () => /Ana Pereira[\s\S]*Invited/i.test(await dialog.locator('.guest-roster').innerText()));
  step(`roster: ${(await dialog.locator('.guest-roster').innerText()).replace(/\s+/g, ' ')}`);
  await p.screenshot({ path: path.join(OUT, 'groups-details.png') });

  // ------------------------------------------------------------ the client, in a browser
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const g = await ctx.newPage();
  g.on('pageerror', (e) => console.log('[guest pageerror]', e.message));
  const first = await g.goto(link);
  step(`the link opens ${g.url().split('#')[0]} (${first?.status()})`);
  assert.ok(g.url().startsWith(`${siteUrl}/app/`), 'the gateway sends the browser to the web app');
  await g.locator('.onboard').waitFor({ timeout: 30000 });
  step(`guest's first page: ${(await g.locator('.onboard').innerText()).replace(/\s+/g, ' ').slice(0, 260)}`);
  await g.locator('#display-name, .onboard input.input').first().fill('Ana Pereira');
  await g.getByRole('button', { name: 'Join as a guest', exact: true }).click();
  await g.locator('.frame').waitFor({ timeout: 30000 });
  const greq = (op: string, data?: unknown) => g.evaluate(([o, d]: [string, unknown]) => (window as any).dex.request(o, d), [op, data] as [string, unknown]);
  const welcome = g.locator('.dialog', { hasText: 'Welcome to' });
  await welcome.waitFor({ timeout: 10000 });
  step(`guest's welcome: ${(await welcome.innerText()).replace(/\s+/g, ' ').slice(0, 300)}`);
  await welcome.getByRole('button', { name: 'Start' }).click();
  const gConvs = (await greq('conv.list')) as any[];
  assert.deepEqual(gConvs.map((c) => c.name), ['Pipe rack north']);
  const seen = ((await greq('directory.list')) as any).users.map((u: any) => u.displayName).sort();
  assert.deepEqual(seen, ['Ana Pereira', 'Priya Raman', 'Ravi Kumar']);
  await assert.rejects(greq('conv.browse').then((l: any) => { if (l.length) throw new Error('browsed'); throw new Error('nothing to browse'); }), /nothing to browse/);
  step(`guest sees one conversation (${gConvs[0].name}) and three people (${seen.join(', ')}); not the office owner`);

  // both ways, read off each screen
  await g.evaluate((id: string) => window.dispatchEvent(new CustomEvent('dex-open', { detail: id })), made.id);
  await greq('msg.send', { convId: made.id, body: 'Hello from the client side', clientId: 'g1' });
  await until('Priya sees the client’s message', async () => /Hello from the client side/.test(await p.locator('.timeline').innerText()));
  const run = p.locator('.timeline .run-head', { hasText: 'Ana Pereira' }).last();
  assert.match(await run.locator('.guest-badge').innerText(), /client/i);
  await req('msg.send', { convId: made.id, body: 'Welcome Ana, drawings follow today', clientId: 'p1' });
  await until('the client sees Priya’s message', async () => /Welcome Ana, drawings follow today/.test(await g.locator('.timeline').innerText()));
  const tl = (await p.locator('.timeline').innerText()).replace(/\s+/g, ' ');
  assert.match(tl, /invited Ana Pereira as a guest from outside the office/);
  assert.match(tl, /made Ravi Kumar an admin/);
  step(`both ways; in Priya's timeline Ana is badged "${(await run.locator('.guest-badge').innerText()).trim()}"; notices: ${[...tl.matchAll(/(You|Ravi Kumar) (added|made|invited|renamed|changed)[^.“]{0,60}/g)].map((m) => m[0].trim()).join(' / ')}`);
  // the guest's own screen: no way to add people or to the directory
  await g.locator('.pane-head .head-more').click();
  const gItems = (await g.locator('.head-menu [role="menuitem"]').allInnerTexts()).map((t) => t.trim());
  assert.ok(!gItems.includes('Invite a guest…'));
  await g.keyboard.press('Escape');
  step(`guest's "..." menu: ${gItems.join(' | ')}`);

  // ------------------------------------------------------------ end the client's access, remove Ravi
  const anaRow = dialog.locator('.guest-roster .member-row', { hasText: 'Ana Pereira' });
  await until('the roster shows the guest', async () => /Access until/.test(await anaRow.innerText()));
  step(`roster now: ${(await dialog.locator('.guest-roster').innerText()).replace(/\s+/g, ' ')}`);
  await anaRow.getByRole('button', { name: 'End access' }).click();
  await p.getByRole('button', { name: 'End access' }).last().click();
  await until('the client is signed out', async () => !(await g.locator('.frame').count()) || /ended|no longer|removed|access/i.test(await g.locator('body').innerText()), 20000);
  await assert.rejects(greq('conv.list'));
  step(`access ended; the guest's page: ${(await g.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 200)}`);

  await raviRow.getByRole('button', { name: /^Remove Ravi Kumar/ }).click();
  await p.getByRole('button', { name: 'Remove', exact: true }).last().click();
  await until('Ravi is out of the group', async () => !(await conv(made.id)).members.includes(ravi.session!.me.id));
  assert.ok(!((await ravi.request('conv.list')) as any[]).some((c) => c.id === made.id));
  step('Ravi removed: the group is gone from his list');

  // ------------------------------------------------------------ a one-to-one invite, from the Direct list
  await p.keyboard.press('Escape');
  await owner.request('admin.policy.set', { spaceGuestInvites: true });
  const direct: any = await req('guests.inviteDirect', { userIds: [(await conv(made.id)).createdBy], name: 'Carl Consultant', days: 7, kind: 'guest' });
  assert.deepEqual(direct.spaceIds, []);
  step(`one-to-one invite (hub): for ${direct.guestName}, with ${direct.directWith.length} person, link ${direct.outside?.link ? 'yes' : 'no'}`);
  console.log('PASSED groups');
} catch (e) {
  failed = true;
  console.error('FAILED groups:', (e as Error).stack ?? e);
  await p.screenshot({ path: path.join(OUT, 'groups-failed.png') }).catch(() => {});
} finally {
  await browser.close().catch(() => {});
  await a.app.close().catch(() => {});
  ravi.disconnect(); owner.disconnect();
  await hub.stop().catch(() => {});
  site.close();
  killTree(gw.pid);
  process.exit(failed ? 1 : 0);
}
