// The app's own controls, not the browser's: questions before something that cannot be undone come in the
// app's dialog (confirm.tsx), never the system's confirm box; tick boxes and one-of-many dots are drawn in the
// app's ink (controls.css); on/off settings that take effect at once are switches. Walked on the Dexterity One
// screens (Control room ▸ Integrations, Nib's wrap-up), Control room sections, Settings, a Space's settings
// and the automation rule editor. Run with POL1_ISOLATED=1 so the hub is a throwaway one on its own port.
// One is "connected" to a dead address on this PC (127.0.0.1:9): nothing outside is ever contacted.
// CONTROLS_SHOTS=1 saves two screenshots (one light, one dark) of the Dexterity One area.
import assert from 'node:assert/strict';
import { startOffice, launch, sleep, shot } from './harness.mts';
import { OFFICE, seedOffice } from './officeseed.mts';

const SHOTS = process.env.CONTROLS_SHOTS === '1';
let failed = 0;
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };
const step = async (name: string, f: () => Promise<void>) => { try { await f(); } catch (e) { failed++; console.log(`FAIL ${name}: ${(e as Error).message.split('\n')[0]}`); } };

const { hub, owner } = await startOffice('controls');
const localToday = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
const at = (h: number, m = 0) => { const [y, mo, d] = localToday.split('-').map(Number); return new Date(y, mo - 1, d, h, m).getTime(); };
const seeded = await seedOffice(hub, owner, OFFICE, ['vikram', 'karthik']);
const { app, page } = await launch('karthik', 'Karthik Subramanian', { width: 1440, height: 900 });
let native = 0;
page.on('dialog', (d: any) => { native++; console.log(`[system dialog] ${d.type()}: ${d.message().slice(0, 80)}`); void d.dismiss().catch(() => {}); });

/** What on screen still looks like the browser's own control. */
const audit = async (where: string) => {
  const r = await page.evaluate(() => {
    const vis = (e: Element) => !!((e as HTMLElement).offsetParent || e.getClientRects().length);
    const out: string[] = [];
    let boxes = 0;
    for (const e of document.querySelectorAll<HTMLInputElement>('input[type=checkbox], input[type=radio]')) {
      if (!vis(e)) continue;
      boxes++;
      if (getComputedStyle(e).appearance !== 'none') out.push(`browser ${e.type}: ${(e.closest('label')?.textContent ?? e.getAttribute('aria-label') ?? '').slice(0, 50)}`);
    }
    for (const e of document.querySelectorAll('select')) if (vis(e) && !e.classList.length) out.push(`select with no class: ${e.getAttribute('aria-label') ?? ''}`);
    for (const e of document.querySelectorAll('button')) {
      if (!vis(e)) continue;
      const cs = getComputedStyle(e);
      if (cs.appearance === 'auto' && cs.backgroundColor === 'rgb(239, 239, 239)') out.push(`plain button: ${(e.textContent || e.getAttribute('aria-label') || '').slice(0, 50)}`);
    }
    for (const e of document.querySelectorAll('progress, meter, dialog')) if (vis(e)) out.push(`<${e.tagName.toLowerCase()}>`);
    return { boxes, switches: [...document.querySelectorAll('[role=switch]')].filter(vis).length, selects: [...document.querySelectorAll('select')].filter(vis).length, out };
  });
  console.log(`audit ${where}: ${r.boxes} tick boxes/dots, ${r.switches} switches, ${r.selects} selects; browser-looking: ${r.out.length ? r.out.join(' | ') : 'none'}`);
  check(r.out.length === 0, `${where}: nothing drawn as the browser's own control`);
};
/** A ticked box is filled with the theme's accent, in both themes. */
const tickInk = async (where: string) => {
  for (const theme of ['light', 'dark']) {
    const r = await page.evaluate((t: string) => {
      document.documentElement.dataset.theme = t;
      const probe = document.createElement('i');
      probe.style.cssText = 'position:fixed;background:var(--accent)';
      document.body.appendChild(probe);
      const accent = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const box = [...document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].find((e) => e.checked && e.getClientRects().length);
      const sw = [...document.querySelectorAll<HTMLElement>('[role=switch][aria-checked=true]')].find((e) => e.getClientRects().length);
      const prev = box?.style.transition ?? '';
      if (box) box.style.transition = 'none';
      const out = { accent, box: box ? getComputedStyle(box).backgroundColor : null, sw: sw ? getComputedStyle(sw).backgroundColor : null };
      if (box) box.style.transition = prev;
      return out;
    }, theme);
    console.log(`ink ${where} (${theme}): accent ${r.accent}, ticked box ${r.box}, switch on ${r.sw}`);
    if (r.box) check(r.box === r.accent, `${where}: a ticked box is in the accent (${theme})`);
    if (r.sw) check(r.sw === r.accent, `${where}: a switch that is on is in the accent (${theme})`);
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
};
const controlRoom = async (tab: RegExp) => {
  if (!(await page.getByRole('group', { name: 'Admin section' }).isVisible().catch(() => false))) {
    await page.locator('.me-btn').click();
    await page.getByRole('menuitem', { name: /Control room/ }).click();
  }
  await page.getByRole('group', { name: 'Admin section' }).getByRole('button', { name: tab }).click();
  await sleep(500);
};
const ask = (title: string | RegExp) => page.getByRole('dialog', { name: title });

try {
  const dir = (await owner.request('directory.list')).users;
  const karthikId = dir.find((x: any) => x.account.endsWith('\\karthik'))?.id as string;
  await seeded.profiles({ karthik: karthikId });
  const ids = Object.fromEntries([...seeded.ids]) as Record<string, string>;
  await owner.request('admin.setRole', { userId: karthikId, role: 'admin' });
  await owner.request('conv.create', { kind: 'space', name: 'Design', members: [karthikId, ids.priya] });
  await owner.request('admin.nib.set', {
    givers: [{ userId: ids.priya, kind: 'area', scope: 'Area 4' }], managers: [owner.session.me.id], workdays: [0, 1, 2, 3, 4, 5, 6],
    projects: [{ code: 'P-12', name: 'Refinery revamp' }], startPromptAt: '09:45', wrapAt: '18:00', digestAt: '19:00', followUpAt: '21:00', nudgeLimit: 3,
  });
  // "connected" to nothing: an address on this PC where no One listens
  await owner.request('admin.one.set', { settings: JSON.stringify({ one: { url: 'https://127.0.0.1:9', fingerprint: 'ab'.repeat(32), token: 'dxo_testtoken_0123456789abcdef' } }) });
  const t = at(17, 40); hub.nib.setClock(t); hub.nib.tick(t);
  const user = hub.store.userById(karthikId);
  hub.nib.handle('nib.start', user, { givers: [ids.priya] });
  hub.nib.handle('nib.item.save', user, { giverId: ids.priya, project: 'P-12', activity: 'Isometrics, area 4 pipe rack', qty: { done: 9, total: 12, unit: 'isos' } });
  await page.reload(); await page.locator('.frame').waitFor();

  // ------------------------------------------------ 1. Dexterity One in Nib's wrap-up: a switch, not a tick box
  await step('Nib wrap-up', async () => {
    await page.locator('.nib-btn').first().click();
    await page.locator('.nib-tray').waitFor();
    await page.locator('.nib-skill').first().click();
    await page.locator('.nib-wrapup').waitFor();
    const sw = page.getByRole('switch', { name: 'Also put my sheet in my daily log in Dexterity One' });
    await sw.scrollIntoViewIfNeeded();
    check(await sw.getAttribute('aria-checked') === 'true', 'Nib: the Dexterity One switch is a switch, and on');
    check(await page.locator('.nib-one-box input[type=checkbox]').count() === 0, 'Nib: no tick box left in the Dexterity One box');
    check((await page.locator('.nib-one-box .toggle-row').innerText()).includes('Also put my sheet in my daily log in Dexterity One'), 'Nib: the switch has its words beside it');
    await tickInk('Nib wrap-up');
    await page.locator('.nib-one-box .toggle-row').click();   // the whole row toggles, as the label did
    await page.getByRole('switch', { name: 'Also put my sheet in my daily log in Dexterity One', checked: false }).waitFor({ timeout: 8000 });
    await sw.focus(); await page.keyboard.press('Space');     // and from the keyboard
    await page.getByRole('switch', { name: 'Also put my sheet in my daily log in Dexterity One', checked: true }).waitFor({ timeout: 8000 });
    check(true, 'Nib: the switch turns off by a click on its row and on again with Space');
    await audit('Nib wrap-up');
    if (SHOTS) { await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; }); await sleep(300); await shot(page, 'controls-one-nib-dark'); await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; }); }
    await page.keyboard.press('Escape');
    if (await page.locator('.nib-tray').isVisible().catch(() => false)) await page.locator('.nib-tray').getByRole('button', { name: /Close/ }).first().click().catch(() => {});
  });

  // ------------------------------------------------ 2. Control room ▸ Integrations ▸ Dexterity One: Stop asks in the app's dialog
  await step('Control room: Dexterity One', async () => {
    await controlRoom(/^Integrations/);
    const card = page.locator('section.zoho-admin', { hasText: 'Dexterity One · the daily log' });
    await card.scrollIntoViewIfNeeded();
    const stop = card.getByRole('button', { name: 'Stop', exact: true });
    await stop.click();
    const d = ask('Stop sending day sheets to Dexterity One?');
    await d.waitFor({ timeout: 5000 });
    check(native === 0, 'One: Stop opens no system box');
    check((await d.innerText()).includes('Days still waiting are dropped.'), 'One: the dialog says what happens');
    check(await page.evaluate(() => document.activeElement?.textContent) === 'Keep it', 'One: the safe button has the focus');
    check(await d.getAttribute('aria-modal') === 'true', 'One: the dialog is modal');
    const box = await d.boundingBox();
    check(!!box && box.width > box.height, `One: the dialog is wider than tall (${Math.round(box!.width)} x ${Math.round(box!.height)})`);
    if (SHOTS) await shot(page, 'controls-one-stop-light');
    await page.keyboard.press('Escape');
    await d.waitFor({ state: 'hidden' });
    check(await stop.isVisible(), 'One: Escape keeps it connected');
    check(await page.evaluate(() => document.activeElement?.textContent) === 'Stop', 'One: the focus goes back to Stop');
    await stop.click();
    await ask('Stop sending day sheets to Dexterity One?').getByRole('button', { name: 'Stop sending' }).click();
    await card.getByText('Not connected.').waitFor({ timeout: 8000 });
    check(true, 'One: "Stop sending" disconnects it');
    await audit('Control room ▸ Integrations');
  });

  // ------------------------------------------------ 3. other Control room sections
  await step('Control room: Organisation', async () => {
    await controlRoom(/^Organisation/);
    await page.getByRole('button', { name: /^Delete /, }).first().click();
    const d = ask(/^Delete .+\?$/);
    await d.waitFor({ timeout: 5000 });
    check(native === 0, 'Organisation: deleting a department asks in the app\'s dialog');
    await d.getByRole('button', { name: 'Keep it' }).click();
    await audit('Control room ▸ Organisation');
  });
  await step('Control room: Compliance', async () => {
    await controlRoom(/^Compliance/);
    const sel = page.locator('#r-space');
    const before = await sel.inputValue();
    const opt = await sel.locator('option').nth(1).getAttribute('value');
    await sel.selectOption(opt!);
    const d = ask('Delete older messages for good?');
    await d.waitFor({ timeout: 5000 });
    check(native === 0, 'Compliance: a retention period asks in the app\'s dialog');
    await d.getByRole('button', { name: 'Keep it' }).click();
    await sleep(300);
    check(await sel.inputValue() === before, 'Compliance: "Keep it" leaves the retention as it was');
    const sw = page.getByRole('switch', { name: 'Include earlier versions (held)' });
    await sw.scrollIntoViewIfNeeded();
    const was = await sw.getAttribute('aria-checked');
    await page.locator('.toggle-row', { hasText: 'Include earlier versions (held)' }).click();
    check(await sw.getAttribute('aria-checked') !== was, 'Compliance: "Include earlier versions" is a switch and turns');
    await audit('Control room ▸ Compliance');
  });
  for (const [tab, name] of [[/^Policies/, 'Policies'], [/^People & roles/, 'People & roles'], [/^Guests/, 'Guests'], [/^Nib & day sheets/, 'Nib & day sheets'], [/^Backups & leavers/, 'Backups & leavers'], [/^Outside the office/, 'Outside the office']] as Array<[RegExp, string]>) {
    await step(`Control room: ${name}`, async () => { await controlRoom(tab); await audit(`Control room ▸ ${name}`); if (name === 'Policies') await tickInk('Control room ▸ Policies'); });
  }
  await page.keyboard.press('Escape');
  await sleep(300);

  // ------------------------------------------------ 4. Settings
  await step('Settings', async () => {
    await page.locator('.me-btn').click();
    await page.getByRole('menuitem', { name: /^(Settings|Preferences)/ }).first().click();
    await sleep(700);
    await audit('Settings');
    await tickInk('Settings');
    await page.keyboard.press('Escape');
    await sleep(300);
  });

  // ------------------------------------------------ 5. a Space: its settings (People panel) and the automation rule editor
  // a group's settings live in Group details (the "..." menu) since group management: one-of-two choices, no tick boxes
  await step('Group details', async () => {
    await page.getByRole('button', { name: /^Spaces/ }).first().click();
    await page.locator('.sb-row', { hasText: 'Design' }).click();
    await page.getByRole('button', { name: 'More for this conversation' }).click();
    await page.getByRole('menuitem', { name: 'Group details…' }).click();
    const post = page.getByRole('group', { name: 'Who can post' });
    await post.waitFor({ timeout: 8000 });
    await audit('Group details');
    const other = post.locator('button[aria-pressed="false"]').first();
    const words = (await other.innerText()).trim();
    await other.focus(); await page.keyboard.press('Enter');
    await page.getByRole('group', { name: 'Who can post' }).locator('button[aria-pressed="true"]', { hasText: words }).waitFor({ timeout: 8000 });
    check(true, `Group details: "${words}" is chosen from the keyboard`);
    await tickInk('Group details');
    await page.getByRole('dialog').last().getByRole('button', { name: 'Close' }).first().click();
    await sleep(300);
  });
  await step('Automation rule editor', async () => {
    await page.getByRole('button', { name: 'More for this conversation' }).click();
    await page.getByRole('menuitem', { name: 'Automations…' }).click();
    const sheet = page.getByRole('dialog', { name: 'Automations' });
    await sheet.waitFor();
    const add = sheet.locator('.fl-tab-add');
    if (await add.count()) await add.click(); else await sheet.getByRole('button', { name: /blank|New rule|Start/i }).first().click();
    await sheet.locator('.fl-node').first().waitFor({ timeout: 8000 });
    await audit('Automation rule editor (rule open)');
    const n = await sheet.locator('.fl-node').count();
    for (let i = 0; i < n; i++) { await sheet.locator('.fl-node').nth(i).click(); await sleep(250); await audit(`Automation rule editor (part ${i + 1} of ${n})`); }
    await tickInk('Automation rule editor');
  });

  check(native === 0, `no system alert / confirm / prompt box opened in the whole walk (${native})`);
  assert.equal(failed, 0, `${failed} check(s) failed`);
  console.log('CONTROLS E2E PASSED');
} catch (e) { if (!SHOTS) await shot(page, 'controls-FAIL').catch(() => {}); throw e; } finally { await app.close().catch(() => {}); owner.disconnect(); await hub.stop(); }
