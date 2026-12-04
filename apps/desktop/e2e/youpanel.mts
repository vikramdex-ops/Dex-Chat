// Your own tile's menu as one wide panel, and Preferences as an indexed two-column schedule with a filter.
import assert from 'node:assert/strict';
import { startOffice, launch, shot, sleep } from './harness.mts';
const { owner, hub } = await startOffice('youpanel');
const { app, page } = await launch('priya', 'Priya Raman', { width: 1366, height: 768 });
try {
  const users = (await owner.request('directory.list')).users;
  const priya = users.find((u: any) => u.account.endsWith('priya'))!;
  await owner.request('admin.setRole', { userId: priya.id, role: 'admin' });
  await page.reload(); await page.locator('.frame').waitFor();

  // the menu: day and presence side by side, nothing to scroll at 768 px high
  await page.locator('.me-btn').click();
  const menu = page.locator('.me-menu');
  await menu.waitFor();
  await page.getByRole('menuitem', { name: /Start my day/ }).waitFor();
  const cols = await menu.locator('.me-col').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x, y: r.y, w: r.width })));
  assert.equal(cols.length, 2, 'day and presence columns');
  assert.ok(cols[1].x > cols[0].x + cols[0].w - 2 && Math.abs(cols[1].y - cols[0].y) < 2, `side by side: ${JSON.stringify(cols)}`);
  const fit = await menu.evaluate((m) => ({ sh: m.scrollHeight, ch: m.clientHeight, h: m.getBoundingClientRect().height }));
  assert.ok(fit.sh <= fit.ch + 1, `the menu does not scroll: ${JSON.stringify(fit)}`);
  assert.ok(fit.h < 560, `the menu is short: ${fit.h}`);
  for (const name of [/Preferences/, /Shortcuts/, /Control room/, /Updates/]) await menu.getByRole('menuitem', { name }).waitFor();
  // the note under the tiles says what the tile under the pointer does
  await menu.getByRole('menuitemradio', { name: /Heads-down/ }).hover();
  assert.match(await menu.locator('.show-as-note').innerText(), /Heads-down · Focused/);
  await shot(page, 'youpanel-01-menu');
  // timed No interruptions still works from the tiles
  await menu.getByRole('menuitemradio', { name: /No interruptions/ }).click();
  await page.getByRole('button', { name: 'Rest of today' }).click();
  await sleep(600);
  const me = (await owner.request('directory.list')).users.find((u: any) => u.id === priya.id);
  assert.equal(me.availability, 'dnd');
  await page.locator('.me-btn').click();
  assert.equal(await menu.getByRole('menuitemradio', { name: /No interruptions/ }).getAttribute('aria-checked'), 'true');
  assert.match(await menu.locator('.me-head-avail').innerText(), /NO INTERRUPTIONS/);
  await shot(page, 'youpanel-02-menu-dnd');
  await page.keyboard.press('Escape');

  // Preferences: an index of every section, two columns, a filter
  await page.keyboard.press('Control+,');
  const nav = page.getByRole('navigation', { name: 'Preferences sections' });
  await nav.waitFor();
  await page.getByRole('heading', { name: 'Notifications' }).waitFor();
  await sleep(400);
  const index = await nav.locator('.prefs-list button').allInnerTexts();
  assert.ok(index.length >= 10, `sections indexed: ${index.length}`);
  assert.match(index[0], /^01\s*Profile/);
  const xs = await page.locator('.prefs .settings > section').evaluateAll((els) => [...new Set(els.map((e) => Math.round(e.getBoundingClientRect().x)))]);
  assert.equal(xs.length, 2, `sections flow in two columns: ${xs}`);
  const body = await page.locator('.sheet-body').evaluate((b) => ({ sh: b.scrollHeight, ch: b.clientHeight }));
  assert.ok(body.sh / body.ch < 3.2, `Preferences is about three screens or fewer: ${JSON.stringify(body)}`);
  await shot(page, 'youpanel-03-prefs');
  // the numbers stay put while filtering
  await page.getByRole('searchbox', { name: 'Find a setting' }).fill('quiet hours');
  await sleep(200);
  const shown = await page.locator('.prefs .settings > section:not([data-miss]) > h3').allInnerTexts();
  assert.equal(shown.length, 1, `one section matches: ${shown}`);
  assert.match(shown[0], /Notifications/i);
  assert.equal(await page.locator('.prefs .settings > section:not([data-miss]) > .setting:not([data-miss])').count(), 1, 'only the Quiet hours row');
  const no = await page.locator('.prefs .settings > section:not([data-miss]) > h3').getAttribute('data-no');
  assert.equal(no, index.find((t) => /Notifications/.test(t))!.slice(0, 2));
  await shot(page, 'youpanel-04-filter');
  await page.getByRole('searchbox', { name: 'Find a setting' }).fill('');
  // a click on the index brings that section up
  await nav.getByRole('button', { name: /About/ }).click();
  await sleep(900);
  assert.ok(await nav.getByRole('button', { name: /About/ }).evaluate((b) => b.classList.contains('seen')), 'About marked on screen');
  // narrow window: one column, no index list
  await page.setViewportSize({ width: 820, height: 768 });
  await sleep(300);
  assert.equal(await nav.locator('.prefs-list').isVisible(), false);
  await shot(page, 'youpanel-05-prefs-narrow');
  console.log('YOUPANEL E2E PASSED');
} catch (e) { await shot(page, 'youpanel-FAIL'); throw e; } finally { await app.close(); owner.disconnect(); await hub.stop(); }
