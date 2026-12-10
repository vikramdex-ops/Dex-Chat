// The browser guest's tiles match the app's: with the host's camera off her chosen office background is
// behind her initial; the speaker's name gets the highlighter stroke (the page listens to each voice
// itself); and people on hold are listed in a dashed, neutral line with an ON HOLD cell.
// Priya hosts in the app; Dana joins in Chromium through the real gateway Worker (wrangler dev).
// Checked in the DOM; screenshots of the landing page a client opens (light and dark) and the meeting.
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import pw from 'playwright-core';
import { startOffice, launch, sleep, OUT, voices, killTree } from './harness.mts';
import { fileURLToPath as rootPath } from 'node:url';
const ROOT = rootPath(new URL('../../../', import.meta.url));

const free = async () => { const s = net.createServer(); await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r())); const p = (s.address() as net.AddressInfo).port; await new Promise<void>((r) => s.close(() => r())); return p; };
const { owner, hub } = await startOffice('guesttile');
const gwPort = await free();
const gw = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--ip', '127.0.0.1', '--port', String(gwPort), '--persist-to', path.join(OUT, `gw-state-${Date.now()}`), '--show-interactive-dev-session=false'], { cwd: path.join(ROOT, 'apps/gateway'), detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise<void>((res, rej) => { const t = setTimeout(() => rej(new Error('wrangler did not start')), 120_000); const on = (b: Buffer) => { if (/Ready on/.test(b.toString())) { clearTimeout(t); res(); } }; gw.stdout!.on('data', on); gw.stderr!.on('data', on); });
gw.stdout!.resume(); gw.stderr!.resume();
const gwUrl = `http://127.0.0.1:${gwPort}`;
await owner.request('admin.remote.set', { url: gwUrl, enabled: true });
for (let i = 0; i < 80 && !(await owner.request('admin.remote.get')).status.connected; i++) await sleep(100);
assert.ok((await owner.request('admin.remote.get')).status.connected, 'hub reached the gateway');

const a = await launch('priya', 'Priya Raman', { audio: voices().a });
const browser = await pw.chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${voices().b}`] });
const gShot = (p: any, name: string) => p.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: /landing/.test(name) });
try {
  await a.page.reload(); await a.page.locator('.frame').waitFor();
  // Priya starts a meeting with her camera off, picks Blueprint, and turns the guest link on
  await a.page.locator('.lens-bar .lens', { hasText: 'Meet' }).click();
  await a.page.getByLabel('Meeting title').fill('Client review: pump skid');
  await a.page.getByRole('button', { name: 'Start meeting' }).click();
  await a.page.getByRole('button', { name: 'Leave Room' }).waitFor({ timeout: 20000 });
  await a.page.locator('button[title^="What is behind you"]').first().click();
  await a.page.locator('.room-bg-grid').getByRole('radio', { name: 'Blueprint' }).click();
  await a.page.keyboard.press('Escape');
  await a.page.locator('.guest-settings summary').click();
  await a.page.getByRole('switch', { name: 'Guests can join from a browser' }).click();
  await a.page.locator('.guest-url').waitFor({ timeout: 10000 });
  const url = (await a.page.locator('.guest-url').innerText()).trim();

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  // Dana opens the link, gives her name, checks camera and mic, and is admitted
  const g = await ctx.newPage();
  g.on('pageerror', (e: Error) => console.log('[guest pageerror]', e.message));
  g.on('console', (m: any) => { if (m.type() === 'error') console.log('[guest console]', m.text()); });
  await g.goto(url);
  await g.locator('#join-name').waitFor();
  await g.locator('#join-name').fill('Dana Wright');
  // position and company: the host reads them as one line beside her name
  await g.locator('#join-position').fill('Piping Lead');
  await g.locator('#join-company').fill('Acme Engineering');
  // the landing page a client sees when they open the link, light and dark
  await sleep(800);
  await gShot(g, 'guesttile-01-landing-light');
  await g.emulateMedia({ colorScheme: 'dark' }); await sleep(300); await gShot(g, 'guesttile-01-landing-dark'); await g.emulateMedia({ colorScheme: 'light' });
  // the user guide's picture of the form (docs/guide/figures/fig-meet-join-form.png), named as the guide's example is
  const figCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const fig = await figCtx.newPage();
  await fig.goto(url);
  await fig.locator('#join-name').fill('Asha Rao');
  await fig.locator('#join-position').fill('Piping Lead');
  await fig.locator('#join-company').fill('Acme Engineering');
  await fig.locator('#join-company').blur();
  await sleep(600);
  await fig.locator('form.join').screenshot({ path: path.join(OUT, 'guesttile-fig-join-form.png') });
  await figCtx.close();
  // the same page at phone width: the three fields and Join are one above the other, nothing wider than the screen
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const gp = await phone.newPage();
  await gp.goto(url);
  await gp.locator('#join-name').fill('Dana Wright');
  await gp.locator('#join-position').fill('Piping Lead');
  await gp.locator('#join-company').fill('Acme Engineering');
  await sleep(600);
  const fit = await gp.evaluate(() => {
    const box = (q: string) => { const r = document.querySelector(q)!.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), h: Math.round(r.height) }; };
    return { wide: document.documentElement.scrollWidth, view: window.innerWidth, name: box('#join-name'), position: box('#join-position'), company: box('#join-company'), join: box('form.join button[type=submit]') };
  });
  console.log('phone fit', JSON.stringify(fit));
  assert.ok(fit.wide <= fit.view, `the page is no wider than the phone (${fit.wide} > ${fit.view})`);
  for (const k of ['name', 'position', 'company', 'join'] as const) { assert.ok(fit[k].l >= 0 && fit[k].r <= fit.view, `${k} is inside the screen`); assert.ok(fit[k].h >= 42, `${k} is tall enough to tap`); }
  assert.ok(fit.name.b <= fit.position.t && fit.position.b <= fit.company.t && fit.company.b <= fit.join.t, 'name, position, company and Join are stacked in that order');
  await gp.screenshot({ path: path.join(OUT, 'guesttile-01-landing-phone.png'), fullPage: true });
  await gp.locator('#join-company').scrollIntoViewIfNeeded();
  await gp.screenshot({ path: path.join(OUT, 'guesttile-01-landing-phone-form.png') });
  await phone.close();
  await g.getByRole('button', { name: 'Check camera and mic' }).click();
  await g.locator('.preview video').waitFor({ timeout: 15000 });
  await g.getByRole('button', { name: /Join the meeting|Ask to join/ }).click();
  const row = a.page.locator('.room-lobby li', { hasText: 'Dana Wright' });
  await row.waitFor({ timeout: 20000 });
  assert.match(await row.innerText(), /Piping Lead, Acme Engineering/);
  await row.getByRole('button', { name: 'Admit' }).click();
  await g.locator('.room .tile').first().waitFor({ timeout: 20000 });

  // Priya's tile on Dana's page: Blueprint behind her initial, the caption on its own plate
  const priya = g.locator('.room .tile', { hasText: 'PRIYA' }).first();
  await priya.waitFor({ timeout: 15000 });
  await g.waitForFunction(() => [...document.querySelectorAll<HTMLElement>('.room .tile')].some((t) => /PRIYA/.test(t.textContent ?? '') && t.dataset.backdrop === 'blueprint'), null, { timeout: 15000 });
  const seen = await priya.evaluate((t: HTMLElement) => ({ image: getComputedStyle(t.querySelector('.face-box')!).backgroundImage.slice(0, 27), initial: !!t.querySelector('.face'), video: t.classList.contains('has-video') }));
  assert.match(seen.image, /^url\("data:image\/jpeg;base64/);
  assert.equal(seen.initial, true);
  assert.equal(seen.video, false);

  // she speaks (a steady test voice): the highlighter stroke is over her name on Dana's page
  const stroke = await g.evaluate(async () => {
    for (let i = 0; i < 1200; i++) {
      const t = [...document.querySelectorAll<HTMLElement>('.room .tile')].find((x) => /PRIYA/.test(x.textContent ?? ''));
      const name = t?.querySelector<HTMLElement>('.cap > span');
      if (t && name && t.classList.contains('speaking') && getComputedStyle(name, '::before').opacity === '1' && getComputedStyle(name).color === 'rgb(21, 25, 27)') return { ink: getComputedStyle(name, '::before').backgroundColor, name: getComputedStyle(name).color };
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  });
  assert.ok(stroke, "Priya is heard speaking on Dana's page");
  assert.equal(stroke!.ink, 'rgb(255, 228, 92)');
  assert.equal(stroke!.name, 'rgb(21, 25, 27)');
  await gShot(g, 'guesttile-02-meeting-backdrop-speaking');
  // her mic off: no stroke
  await a.page.locator('button[title="Turn your mic off"]').click();
  await g.waitForFunction(() => { const t = [...document.querySelectorAll<HTMLElement>('.room .tile')].find((x) => /PRIYA/.test(x.textContent ?? '')); return !!t && !t.classList.contains('speaking'); }, null, { timeout: 15000 });
  await a.page.locator('button[title="Turn your mic on"]').click();

  // As it is: the plain tile again
  await a.page.locator('button[title^="What is behind you"]').first().click();
  await a.page.locator('.room-bg-grid').getByRole('radio', { name: 'As it is' }).click();
  await a.page.keyboard.press('Escape');
  await g.waitForFunction(() => { const t = [...document.querySelectorAll<HTMLElement>('.room .tile')].find((x) => /PRIYA/.test(x.textContent ?? '')); return !!t && !t.dataset.backdrop; }, null, { timeout: 15000 });

  // Priya puts the meeting on hold: Dana's page lists her in a dashed, neutral line (no amber, no stamp)
  await a.page.locator('.tb-controls button.held-btn').click();
  const held = g.locator('.banner.held');
  await held.waitFor({ timeout: 15000 });
  assert.match(await held.innerText(), /ON HOLD[\s\S]*Priya Raman put the meeting on hold/);
  assert.equal(await held.evaluate((e: HTMLElement) => getComputedStyle(e).borderTopStyle), 'dashed');
  await gShot(g, 'guesttile-03-host-on-hold');
  await a.page.locator('.held-bar').getByRole('button', { name: 'Resume' }).click();
  await held.waitFor({ state: 'detached', timeout: 15000 });
  console.log('GUESTTILE E2E PASSED');
} finally {
  await browser.close().catch(() => {});
  await a.app.close().catch(() => {});
  owner.disconnect();
  await hub.stop();
  killTree(gw.pid);
}
