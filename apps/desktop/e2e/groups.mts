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
import { parseSetupCode } from '../../../packages/core/src/remote.ts';
import { HubClient } from '../../../packages/core/src/hub-client.ts';
import { appHeaders } from '../../../apps/meet-site/src/app-headers.ts';
import { OUT, clippedAvatars, killTree, launch, sleep, startOffice } from './harness.mts';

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
// a dialog laid out side by side: two columns at 1360 px, one in a narrow window, in light and in dark
const colsOf = (sel: string) => p.locator(sel).last().evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
async function layout(name: string, sel: string): Promise<void> {
  const box = p.locator('.dialog', { has: p.locator(sel) }).last();
  for (const scheme of ['light', 'dark'] as const) {
    await p.emulateMedia({ colorScheme: scheme });
    await p.waitForTimeout(250);
    assert.equal(await colsOf(sel), 2, `${name}: two columns at 1360 px (${scheme})`);
    const b = (await box.boundingBox())!;
    assert.ok(b.width >= 900 && b.height <= 900, `${name}: wide and not taller than the window (${Math.round(b.width)} x ${Math.round(b.height)})`);
    await p.screenshot({ path: path.join(OUT, `${name}-1360-${scheme}.png`) });
  }
  const bg = await box.evaluate((el) => getComputedStyle(el).backgroundColor);
  const tall = await box.evaluate((el) => el.scrollHeight - el.clientHeight);
  assert.ok(tall <= 0, `${name}: fits a 1360 x 900 window without scrolling (${tall} px over)`);
  await p.emulateMedia({ colorScheme: 'light' });
  await p.setViewportSize({ width: 760, height: 900 });
  await p.waitForTimeout(250);
  assert.equal(await colsOf(sel), 1, `${name}: one column in a narrow window`);
  await p.screenshot({ path: path.join(OUT, `${name}-760-light.png`) });
  const small = await box.evaluate((el) => [...el.querySelectorAll('*')].filter((x) => x.childElementCount === 0 && (x.textContent ?? '').trim() && parseFloat(getComputedStyle(x).fontSize) < 11).map((x) => `${x.className}:${getComputedStyle(x).fontSize}`).slice(0, 5));
  const scroll = await box.evaluate((el) => el.scrollHeight - el.clientHeight);
  await p.setViewportSize({ width: 1360, height: 900 });
  await p.waitForTimeout(250);
  step(`layout ${name}: two columns at 1360 px in light and dark (dark dialog ${bg}), one column at 760 px; text under 11 px: ${small.length ? small.join(', ') : 'none'}; scroll at 760 px wide: ${scroll} px`);
}
// every avatar's presence ring shows whole: no list that scrolls cuts it off at its edge
async function ringsWhole(where: string, scope: string): Promise<void> {
  const r = await clippedAvatars(p, scope);
  assert.ok(r.n > 0, `${where}: avatars to measure`);
  assert.deepEqual(r.cuts, [], `${where}: avatar rings cut off`);
  step(`${where}: ${r.n} avatar${r.n === 1 ? '' : 's'}, every ring whole (${r.sample})`);
}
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
  assert.equal(saved.topic, 'Rack between units 3 and 4', 'the description is only the description');
  assert.equal(saved.project, 'P-12513', 'the project number is a field of its own');
  await until('it is a project group now', async () => /Project group/.test(await dialog.locator('.group-facts').innerText()));
  step(`edited: "${saved.name}", "${saved.topic}", project ${saved.project} -> ${(await dialog.locator('.group-facts').innerText()).replace(/\s+/g, ' ')}`);

  // ------------------------------------------------------------ add, make admin, take it back
  await dialog.getByRole('button', { name: 'Add people', exact: true }).click();
  await dialog.locator('.picker-row', { hasText: 'Ravi Kumar' }).waitFor({ timeout: 8000 });
  await ringsWhole('Group details ▸ Add people', '.group-details');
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
  // before and after: with the row's old padding (6px 0) put back for a moment, the rings are cut at the list's edge
  await p.evaluate(() => { const st = document.createElement('style'); st.id = 'old-member-row'; st.textContent = '.member-row { padding: 6px 0 !important; }'; document.head.append(st); });
  await p.waitForTimeout(150);
  const before = await clippedAvatars(p, '.group-details .group-people');
  await dialog.locator('.group-people').screenshot({ path: path.join(OUT, 'groups-people-rings-before.png'), scale: 'css' });
  await p.evaluate(() => document.getElementById('old-member-row')?.remove());
  await p.waitForTimeout(150);
  assert.ok(before.cuts.length > 0, 'the old padding cut the rings (the check can see the fault)');
  step(`Group details ▸ People with the old row padding: ${before.cuts.length} ring${before.cuts.length === 1 ? '' : 's'} cut: ${before.cuts.join(' | ')}`);
  await ringsWhole('Group details ▸ People', '.group-details .group-people');
  await dialog.locator('.group-people').screenshot({ path: path.join(OUT, 'groups-people-rings-after.png'), scale: 'css' });

  // ------------------------------------------------------------ invite a client
  // allowed unless the office turned it off. Turned off (Priya is not an administrator), the dialog says who can
  assert.equal((await owner.request('policy.get')).spaceGuestInvites, true, 'guest invites from Spaces are on by default');
  await owner.request('admin.policy.set', { spaceGuestInvites: false });
  const no = p.locator('.dialog', { hasText: 'has turned off guest invites' }).last();
  await until('the app knows the office turned guest invites off', async () => { await dialog.getByRole('button', { name: 'Invite a guest', exact: true }).click(); await p.waitForTimeout(300); if (await no.count()) return true; await p.keyboard.press('Escape'); return false; });
  step(`policy off: ${(await no.innerText()).replace(/\s+/g, ' ').slice(0, 330)}`);
  await no.getByRole('button', { name: 'Close', exact: true }).last().click();
  await owner.request('admin.policy.set', { spaceGuestInvites: true });
  await until('the app knows guests may be invited', async () => { await dialog.getByRole('button', { name: 'Invite a guest', exact: true }).click(); if (await p.locator('#guest-name').count()) return true; await p.keyboard.press('Escape'); return false; });
  await p.locator('#guest-name').fill('Ana Pereira');
  await p.locator('#guest-company').fill('ClientCo');
  await p.locator('#guest-email').fill('ana@clientco.example');
  await layout('invite-form', '.guest-form');
  await p.getByRole('button', { name: 'Create invite', exact: true }).click();
  await p.locator('.guest-code .guest-link').waitFor({ timeout: 8000 });
  await layout('invite-made', '.guest-made');
  const made1 = p.locator('.dialog', { has: p.locator('.guest-made') });
  const link = (await p.locator('.guest-code .guest-link').first().innerText()).trim();
  const mail = await p.locator('a.btn[href^="mailto:"]').getAttribute('href');
  assert.ok(link.startsWith(`${gwUrl}/app/#DXC1-`), `a browser link: ${link.slice(0, 60)}`);
  const code = parseSetupCode(link)?.invite ?? '';
  assert.match(code, /^DEX-[A-Z2-9]{5}-[A-Z2-9]{5}$/, 'the link carries the invite');
  assert.ok(mail?.startsWith('mailto:ana%40clientco.example?subject='), 'Write an email is addressed to the guest');
  // guests join in their browser only (management ruling, 11 December 2026): no app to install, no code to paste in an app
  const invitation = (await p.locator('.guest-invitation').innerText()).trim();
  const shown = await made1.innerText();
  const body = decodeURIComponent(mail!.split('&body=')[1] ?? '');
  assert.ok(invitation.includes(link) && body.includes(link), 'the invitation and the email carry the browser link');
  assert.match(invitation, /Open this link in your browser to join\. There is nothing to install/);
  for (const [what, t] of [['the invite dialog', shown], ['the invitation', invitation], ['the email', body]] as const) {
    assert.doesNotMatch(t, /install Dexterity Connect|for Windows|Join as a guest or client|paste this code|code for the app|DexterityConnect-Setup/i, `${what}: nothing about installing the app`);
    assert.ok(!t.includes(code), `${what}: no short code for the app`);
  }
  assert.equal(await made1.locator('.code.big').count(), 0, 'no short code shown');
  assert.deepEqual((await made1.locator('.dialog-actions .btn').allInnerTexts()).map((x) => x.trim()), ['Copy link', 'Write an email', 'Copy invitation']);
  step(`invite made: link ${link.slice(0, 40)}… (carries ${code.slice(0, 4)}…), mailto to ana@clientco.example; no install or app-code wording; buttons Copy link, Write an email, Copy invitation`);
  step(`invitation text:\n${invitation.split('\n').map((l) => `    ${l.slice(0, 110)}`).join('\n')}`);
  await p.locator('.dialog', { has: p.locator('.guest-made') }).getByRole('button', { name: 'Close', exact: true }).click();
  await until('the open invite is listed', async () => /Ana Pereira[\s\S]*Invited/i.test(await dialog.locator('.guest-roster').innerText()));
  step(`roster: ${(await dialog.locator('.guest-roster').innerText()).replace(/\s+/g, ' ')}`);
  await ringsWhole('Group details ▸ Guests and open invites', '.group-details .guest-roster');
  await layout('group-details', '.group-details');
  await p.screenshot({ path: path.join(OUT, 'groups-details.png') });

  // ------------------------------------------------------------ the two shortcuts straight to the invite form
  // Both open Group details and the invite form in one go: the form must be on top, not hidden under Group details.
  const topDialog = () => p.locator('[role="dialog"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  const inviteOnTop = async (how: string) => {
    await p.locator('#guest-name').waitFor({ state: 'visible', timeout: 8000 });
    const order = await topDialog();
    assert.match(order[order.length - 1], /^Invite a guest/, `${how}: the invite form is the topmost dialog (dialogs: ${order.join(' | ')})`);
    assert.ok(order.some((l) => /details/i.test(l)), `${how}: Group details is open under it`);
    const hit = await p.locator('#guest-name').evaluate((el) => { const r = el.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return at === el || el.contains(at); });
    assert.ok(hit, `${how}: the name field is not covered by another dialog`);
    await p.keyboard.press('Escape');
    await until(`${how}: Escape closes the invite form first`, async () => (await p.locator('#guest-name').count()) === 0);
    assert.ok(await dialog.isVisible(), `${how}: Group details stays open after Escape`);
    step(`${how}: invite form on top (dialogs: ${order.join(' | ')}); Escape closed it and Group details stayed`);
  };
  await p.keyboard.press('Escape');
  await until('Group details closes', async () => (await dialog.count()) === 0);
  // from the People panel
  await p.locator('.pane-tab[title="People"]').click();
  const peoplePanel = p.locator('.side-panel[aria-label="People"]');
  await peoplePanel.getByRole('button', { name: 'Invite a guest', exact: true }).click({ timeout: 8000 });
  await inviteOnTop('People panel "Invite a guest"');
  await p.keyboard.press('Escape');
  await until('Group details closes', async () => (await dialog.count()) === 0);
  await peoplePanel.getByRole('button', { name: 'Close', exact: true }).click();
  // from the group's "..." menu; Group details stays open for the rest of the walk
  await p.locator('.pane-head .head-more').click();
  await p.getByRole('menuitem', { name: 'Invite a guest…' }).click();
  await inviteOnTop('"..." menu "Invite a guest…"');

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
  assert.ok(!gItems.some((x) => x.startsWith('Automations')), 'a guest is not offered the rules or their run log');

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

  // ------------------------------------------------------------ a one-to-one invite, from the New Direct conversation screen
  await p.keyboard.press('Escape');
  await p.locator('.icon-btn.accent[title^="New"]').first().click();
  const fresh = p.locator('.dialog', { hasText: 'Someone outside the office' }).last();
  if (!(await fresh.count())) await p.locator('.dialog').last().getByRole('button', { name: 'Direct', exact: true }).click().catch(() => p.locator('.dialog').last().getByRole('radio', { name: 'Direct' }).click());
  await fresh.getByRole('button', { name: 'Invite a guest', exact: true }).click({ timeout: 8000 });
  await p.locator('#guest-name').fill('Carl Consultant');
  const createBtn = p.getByRole('button', { name: 'Create invite', exact: true });
  step(`one-to-one invite dialog: talks to ${(await p.locator('.guest-with').innerText()).replace(/\s+/g, ' ').slice(0, 120)}`);
  if (await createBtn.isDisabled()) await p.locator('.guest-with input[type="checkbox"]').first().check();
  await createBtn.click();
  await p.locator('.guest-code .guest-link').waitFor({ timeout: 8000 });
  // staff testing on the office network: the desktop app's guest path takes the invite the link carries
  const carlCode = parseSetupCode((await p.locator('.guest-code .guest-link').first().innerText()).trim())?.invite ?? '';
  assert.match(carlCode, /^DEX-[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  step(`one-to-one invite made from New Direct conversation: code ${carlCode.slice(0, 4)}…`);
  for (let i = 0; i < 4 && await p.locator('.dialog').count(); i++) await p.keyboard.press('Escape');

  // ------------------------------------------------------------ the guest joins from the desktop app's welcome screen
  const cApp = await launch('carl', 'Carl Consultant', { width: 1100, height: 760, noJoin: true });
  try {
    const cp = cApp.page;
    await cp.getByRole('button', { name: 'Join as a guest or client, with an invite code' }).click({ timeout: 20000 });
    await cp.getByLabel('Guest invite code').fill(carlCode);
    step(`welcome screen, guest path: ${(await cp.locator('.onboard').innerText()).replace(/\s+/g, ' ').slice(0, 400)}`);
    // the test hub by its address, never a hub found on the network
    await cp.getByRole('button', { name: 'Enter the hub address yourself' }).click();
    await cp.locator('.stack-v .field input.input:not(#display-name):not(#invite):not(#office-account)').first().fill(`127.0.0.1:${hub.port}`);
    await cp.getByRole('button', { name: 'Join as a guest or client', exact: true }).click({ timeout: 20000 });
    await cp.locator('.frame').waitFor({ timeout: 20000 }).catch(async (e: Error) => { console.log('guest join page:', (await cp.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 700)); throw e; });
    const creq = (op: string, data?: unknown) => cp.evaluate(([o, d]: [string, unknown]) => (window as any).dex.request(o, d), [op, data] as [string, unknown]);
    const cConvs = (await creq('conv.list')) as any[];
    assert.equal(cConvs.length, 1, 'the one-to-one guest has one conversation');
    assert.equal(cConvs[0].kind, 'direct');
    assert.deepEqual((await creq('conv.deleted.list')), [], 'a guest has no deleted groups');
    step(`desktop welcome screen "Join as a guest or client": Carl is in, with one Direct conversation; page says: ${(await cp.locator('.frame').innerText()).replace(/\s+/g, ' ').slice(0, 160)}`);
  } finally { await cApp.app.close().catch(() => {}); }

  // ------------------------------------------------------------ delete the group, read it, restore it
  await p.evaluate((id: string) => window.dispatchEvent(new CustomEvent('dex-open', { detail: id })), made.id);
  await p.locator('.pane-head .head-more').click({ timeout: 15000 });
  await p.getByRole('menuitem', { name: 'Group details…' }).click();
  await dialog.waitFor({ timeout: 8000 });
  step(`end of Group details: ${(await dialog.locator('.group-end').innerText()).replace(/\s+/g, ' ')}`);
  await dialog.getByRole('button', { name: 'Delete this group', exact: true }).click();
  const sure = p.locator('.dialog', { hasText: 'Nothing is erased' }).last();
  await sure.waitFor({ timeout: 8000 });
  step(`delete asks: ${(await sure.innerText()).replace(/\s+/g, ' ').slice(0, 420)}`);
  await layout('group-delete', '.group-delete');
  await sure.getByRole('button', { name: 'Delete this group', exact: true }).click();
  await until('the group is gone from the list', async () => !(await conv(made.id)));
  assert.ok(!/Pipe rack north/.test(await p.locator('.switchboard, .sb').first().innerText().catch(() => '')), 'not in the Switchboard');
  assert.equal(((await req('search', { q: 'drawings' })) as any).messages.length, 0, 'not in search');
  // the conversation list may be folded to tiles: open it
  if (await p.locator('.sb-fold[aria-expanded="false"]').count()) await p.locator('.sb-fold').click();
  const delLink = p.locator('button.sb-group-title', { hasText: /Deleted groups · 1/i });
  await delLink.waitFor({ timeout: 8000 }).catch(async (e: Error) => { console.log('deleted list:', JSON.stringify(await req('conv.deleted.list')).slice(0, 300), '| titles:', (await p.locator('.sb-group-title').allInnerTexts()).join(' / '), '| dialogs:', await p.locator('.dialog').count()); throw e; });
  await delLink.click();
  const dg = p.locator('.dg');
  await dg.waitFor({ timeout: 8000 });
  await dg.getByRole('button', { name: 'Open Pipe rack north' }).waitFor({ timeout: 8000 });
  step(`Deleted groups: ${(await dg.innerText()).replace(/\s+/g, ' ').slice(0, 420)}`);
  assert.match(await dg.innerText(), /Pipe rack north[\s\S]*P-12513[\s\S]*Deleted by Priya Raman/);
  await dg.getByRole('button', { name: 'Open Pipe rack north' }).click();
  const reader = p.locator('.dg-reader');
  await reader.waitFor({ timeout: 8000 });
  await until('the deleted group reads back', async () => /Welcome Ana, drawings follow today/.test(await reader.innerText()));
  assert.match(await reader.innerText(), /Read-only[\s\S]*Hello from the client side[\s\S]*deleted this group/);
  assert.equal(await reader.locator('textarea, [contenteditable]').count(), 0, 'nothing to type in');
  step(`opened read-only: ${(await reader.innerText()).replace(/\s+/g, ' ').slice(0, 300)}`);
  await layout('deleted-group', '.dg-reader');
  await p.locator('.dialog', { has: p.locator('.dg-reader') }).getByRole('button', { name: 'Close', exact: true }).click();
  await dg.getByRole('button', { name: 'Restore Pipe rack north' }).click();
  await p.getByRole('button', { name: 'Restore this group', exact: true }).click();
  await until('the group is back', async () => !!(await conv(made.id)));
  const back = await conv(made.id);
  assert.equal(back.project, 'P-12513');
  assert.ok(back.members.length >= 1);
  step(`restored: "${back.name}" is back in the list with ${back.members.length} ${back.members.length === 1 ? 'person' : 'people'}, project ${back.project}`);
  // ------------------------------------------------------------ a guest's access is per group: A, ended, then B: only B
  for (let i = 0; i < 4 && await p.locator('.dialog').count(); i++) await p.keyboard.press('Escape');
  const spaceA: any = await req('conv.create', { kind: 'space', name: 'Walk A', private: true, members: [] });
  const spaceB: any = await req('conv.create', { kind: 'space', name: 'Walk B', private: true, members: [] });
  // one computer for both invites: an invite used from a computer the hub has not seen makes a new guest, by design
  const danaDevice = createIdentity();
  const dana = (code: string) => {
    const c = new HubClient({ identity: danaDevice, account: { username: 'dana', domain: 'CLIENTCO', displayName: 'Dana Client', hostname: 'DANA-LAPTOP' } });
    c.setInvite(code);
    c.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint }); // the walk's own hub, by address: never a discovered one
    return c;
  };
  const state = (c: HubClient, kind: string) => until(`Dana's app is ${kind}`, async () => c.state.kind === kind);
  const d1 = dana(((await req('guests.inviteToSpace', { convId: spaceA.id, name: 'Dana Client', days: 7 })) as any).code);
  await state(d1, 'ready');
  const danaId = d1.session!.me.id;
  assert.deepEqual(((await d1.request('conv.list')) as any[]).map((c) => c.name), ['Walk A']);
  await req('guests.end', { userId: danaId, convId: spaceA.id });
  await state(d1, 'rejected');
  assert.ok(!(await conv(spaceA.id)).members.includes(danaId), 'an ended guest is out of the group');
  const d2 = dana(((await req('guests.inviteToSpace', { convId: spaceB.id, name: 'Dana Client', days: 7 })) as any).code);
  await state(d2, 'ready');
  assert.equal(d2.session!.me.id, danaId, 'the same guest');
  const danaSees = ((await d2.request('conv.list')) as any[]).map((c) => c.name);
  assert.deepEqual(danaSees, ['Walk B'], 'only the group the new invite names');
  await assert.rejects(d2.request('msg.list', { convId: spaceA.id }));
  step(`guest invited to Walk A, access ended, invited to Walk B: she sees ${danaSees.join(', ')} and cannot read Walk A`);
  d1.disconnect(); d2.disconnect();

  // ------------------------------------------------------------ a plain member of someone else's group is offered no invite
  const theirs: any = await ravi.request('conv.create', { kind: 'space', name: 'Ravi runs this', private: true, members: [made.createdBy] });
  await until('the group reaches Priya', async () => !!(await conv(theirs.id)));
  await p.evaluate((id: string) => window.dispatchEvent(new CustomEvent('dex-open', { detail: id })), theirs.id);
  await until('the group is open', async () => /Ravi runs this/.test(await p.locator('.pane-head').last().innerText()));
  await p.locator('.pane-head .head-more').last().click({ timeout: 15000 });
  const plain = (await p.locator('.head-menu [role="menuitem"]').allInnerTexts()).map((t) => t.trim());
  assert.ok(plain.includes('Group details…'));
  assert.ok(!plain.includes('Invite a guest…'), 'a plain member is not offered Invite a guest');
  await assert.rejects(req('guests.inviteToSpace', { convId: theirs.id, name: 'Nobody', days: 7 }), /Guests are invited by/);
  await p.keyboard.press('Escape');
  step(`plain member's "..." menu in a group she does not run: ${plain.join(' | ')} (no Invite a guest; the hub refuses it too)`);

  // ------------------------------------------------------------ the same avatar in the other people lists
  await p.locator('.pane-tabs .pane-tab[title="People"]').last().click();
  await p.locator('aside.side-panel[aria-label="People"] .member-row').first().waitFor({ timeout: 8000 });
  await ringsWhole('a Space\'s People panel', 'aside.side-panel[aria-label="People"]');
  await p.locator('.pane-tabs .pane-tab[title="People"]').last().click();
  await p.locator('nav.lens-bar, .lens-dock').getByRole('button', { name: /^Directory/ }).first().click();
  await p.waitForTimeout(800);
  await ringsWhole('Directory', 'main');

  console.log('GROUPS E2E PASSED'); // the words run.mjs looks for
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
