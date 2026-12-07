// A walk through the phone app on the Android emulator against emuhub.mts, as Priya: every lens,
// a busy Space (images and a PDF from the hub through the pinned native connection), a Direct
// (end-to-end encrypted), sending, attaching (upload progress), a link to the browser, people,
// Preferences, search, a notification while in the background, and Back all the way out.
// Each step is tried on its own; the summary lists what failed. Screens: e2e/out/walk-*.png.
//
//   node apps/mobile/e2e/emuhub.mts      (once, in another terminal)
//   node apps/mobile/e2e/emu.mts join    (once per fresh install)
//   node apps/mobile/e2e/walk.mts [step ...]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { adb, connect, launch, OUT, PKG, shot, tap } from './emu.mts';

const hub = JSON.parse(fs.readFileSync(path.join(OUT, 'emuhub.json'), 'utf8')) as { spaceId: string; directId: string };
const only = process.argv.slice(2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Array<{ step: string; ok: boolean; note: string }> = [];
const errors: string[] = [];
const layout: string[] = [];

launch();
const { page, close } = await connect();
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/favicon|ERR_|net::/.test(m.text()) && !/\/favicon\.ico$|\/standard_fonts\/Liberation/.test(m.location().url ?? '')) errors.push(`console: ${m.text().slice(0, 200)}${m.location().url ? ` (${m.location().url.slice(0, 160)})` : ''}`); });
page.on('response', (r) => { if (r.status() >= 400 && !/\/favicon\.ico$|\/standard_fonts\/Liberation/.test(r.url())) errors.push(`http ${r.status()}: ${r.url().slice(0, 160)}`); });
const front = () => adb('shell', 'dumpsys', 'activity', 'activities').match(/topResumedActivity=\S+ \S+ (\S+)/)?.[1] ?? '';

async function settle(): Promise<void> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.waitForFunction(() => !document.documentElement.dataset.keyboard, null, { timeout: 5000 }).catch(() => {});
  await sleep(500);
}

async function step(name: string, fn: () => Promise<string | void>): Promise<void> {
  if (only.length && !only.includes(name)) return;
  try {
    if (!front().startsWith(PKG)) { launch(); await sleep(1500); }
    // whatever the last step left open (a palette, a profile) closes, then its keyboard goes away
    // (the lens bar steps aside while the keyboard is up)
    for (let i = 0; i < 2; i++) { await page.keyboard.press('Escape').catch(() => {}); await sleep(250); }
    await settle();
    const note = (await fn()) || '';
    // at phone width nothing should sit off the screen where it cannot be seen or reached
    const off = await page.evaluate(() => [...document.querySelectorAll('button, a[href], input, select')].filter((b) => {
      const r = b.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(b).visibility === 'hidden') return false;
      if (r.right <= innerWidth + 1 && r.left >= -1) return false;
      for (let p = b.parentElement; p; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        // a strip meant to scroll sideways that shows it can (tabs, chips) is fine
        if ((ox === 'auto' || ox === 'scroll') && p.scrollWidth > p.clientWidth) return !p.matches('.chip-row, .seg, .tabs, [role=tablist], .sheet-tabs');
      }
      return true;
    }).map((b) => (b.getAttribute('aria-label') || b.getAttribute('title') || (b as HTMLElement).innerText || b.tagName).trim().slice(0, 30)));
    if (off.length) layout.push(`${name}: ${[...new Set(off)].join(', ')}`);
    results.push({ step: name, ok: true, note });
  } catch (e) {
    results.push({ step: name, ok: false, note: (e as Error).message.split('\n').filter((l) => l.trim()).slice(0, 3).join(' | ').slice(0, 300) });
    // what the screen held when it failed
    console.log(`[${name}] ` + await page.evaluate(() => JSON.stringify({ lens: document.querySelector('.lens-dock .lens[aria-current]')?.textContent, rows: document.querySelectorAll('.sb-row').length, text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 240) })).catch((x) => String(x)));
  }
  shot(`walk-${name}`);
}

const lens = (name: RegExp) => page.locator('.lens-dock .lens', { hasText: name }).click();
const openConv = async (name: string) => {
  await lens(/Switchboard/i);
  // back on the Switchboard the last conversation is still open; a second tap goes to the list (as on any phone tab bar)
  if (await page.locator('.pane-wrap').count()) { await sleep(400); await lens(/Switchboard/i); }
  // (after a cold start in the background the list can take a while on the emulator)
  await page.locator('.sb-row', { hasText: name }).first().click({ timeout: 60000 });
  await page.locator('.stage textarea').first().waitFor({ timeout: 15000 });
};
const send = async (text: string) => {
  const box = page.locator('.stage textarea').first();
  await box.fill(text);
  await box.press('Enter');
  await page.locator('.msg', { hasText: text }).first().waitFor({ timeout: 15000 });
};

await sleep(2500);
// the conversations are in before the walk starts (a cold start on the software-GPU emulator can take 20 s)
await page.locator('.lens-dock .lens', { hasText: /Switchboard/i }).click().catch(() => {});
await page.waitForFunction(() => document.querySelectorAll('.sb-row').length > 3, null, { timeout: 60000 }).catch(() => console.log('conversations slow to load'));
for (const d of ['Not now', 'Dismiss']) await page.getByRole('button', { name: d }).first().click({ timeout: 1500 }).catch(() => {});

await step('pulse', async () => {
  await lens(/Pulse/i);
  await page.getByText(/Needs you/i).first().waitFor({ timeout: 10000 });
});

await step('space', async () => {
  await openConv('P-12513');
  // images come from the hub through the native, certificate-pinned download
  const imgs = page.locator('.stage img.msg-img, .stage .att-img img, .stage img[src^="http://localhost/_capacitor_file_"], .stage img[src*="_capacitor_file_"]');
  await imgs.first().waitFor({ timeout: 20000 });
  const loaded = await page.evaluate(() => [...document.querySelectorAll<HTMLImageElement>('.stage img')].filter((i) => i.src.includes('_capacitor_file_')).map((i) => i.naturalWidth));
  if (!loaded.length || loaded.some((w) => w === 0)) throw new Error(`images not shown: ${JSON.stringify(loaded)}`);
  await send(`From the phone ${Date.now() % 10000}`);
  return `${loaded.length} images`;
});

/** A small, valid one-page PDF (a title and a line), for the viewer. */
function onePagePdf(title: string): Buffer {
  const text = `BT /F1 28 Tf 60 500 Td (${title}) Tj ET 2 w 60 460 m 780 460 l S`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const at: number[] = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

await step('pdf', async () => {
  await openConv('Drafting standards');
  const name = `GA-${Date.now() % 100000}.pdf`;
  await page.locator('input[type=file]').first().setInputFiles({ name, mimeType: 'application/pdf', buffer: onePagePdf('Pipe rack GA, area 4') });
  await page.locator('.attach-chip.done').first().waitFor({ timeout: 60000 });
  const box = page.locator('.stage textarea').first();
  await box.fill('Revised GA attached');
  await box.press('Enter');
  await page.getByRole('button', { name: `View ${name}` }).first().click({ timeout: 20000 });
  // the page drawn by PDF.js (its legacy build for Android WebViews)
  await page.waitForFunction(() => [...document.querySelectorAll('canvas')].some((c) => c.width > 100 && c.height > 100), null, { timeout: 30000 });
  await sleep(1500);
  const can = await page.evaluate(() => ({ open: !!(window as any).dex.openCopy, save: !!(window as any).dex.saveCopy }));
  if (!can.open || !can.save) throw new Error('the viewer cannot open or save its copy');
  return name;
});

await step('direct', async () => {
  await openConv('Ravi');
  const e2e = await page.evaluate((id) => (window as any).dex.e2eStatus?.(id), hub.directId);
  await send(`Direct from the phone ${Date.now() % 10000}`);
  return `e2e ${JSON.stringify(e2e)}`;
});

await step('attach', async () => {
  await openConv('Site team');
  const seen: number[] = [];
  await page.exposeFunction('__progress', (n: number) => seen.push(n)).catch(() => {});
  await page.evaluate(() => { const w = window as any; w.__offProgress?.(); w.__offProgress = w.dex.onUploadProgress?.((_id: string, sent: number) => w.__progress(sent)); });
  const data = Buffer.alloc(3 * 1024 * 1024, 7);
  await page.locator('input[type=file]').first().setInputFiles({ name: 'site-survey.bin', mimeType: 'application/octet-stream', buffer: data });
  await page.locator('.attach-chip.done').first().waitFor({ timeout: 60000 });
  if (seen.length < 2) throw new Error(`upload progress events: ${seen.length}`);
  return `${seen.length} progress events, last ${seen[seen.length - 1]}`;
});

await step('link', async () => {
  await openConv('Site team');
  await send('Drawing standard: https://example.com/standards');
  await settle(); // a tap measured while the keyboard slides away lands on the wrong spot
  const link = page.locator('.msg', { hasText: 'example.com/standards' }).last().locator('a, button.md-link, .md-link').first();
  const box = await link.boundingBox();
  if (!box) throw new Error('no link');
  await tap(page, box.x + box.width / 2, box.y + box.height / 2);
  await sleep(4000);
  const app = front();
  adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  launch();
  await sleep(1500);
  if (app.startsWith(PKG)) throw new Error('the link did not open another app');
  return `opened in ${app}`;
});

for (const [name, re] of [['desk', /Desk/i], ['calendar', /Calendar/i], ['directory', /Directory/i]] as const) {
  await step(name, async () => { await lens(re); await sleep(1500); });
}

await step('person', async () => {
  await lens(/Directory/i);
  await page.getByText('Ravi Kulkarni').first().click({ timeout: 10000 });
  await sleep(1500);
});

await step('prefs', async () => {
  await page.getByRole('button', { name: /status and Preferences/ }).click();
  await page.getByRole('menuitem', { name: /Preferences/ }).click({ timeout: 5000 });
  await page.getByText(/Notifications check/i).first().waitFor({ timeout: 10000 });
});

await step('search', async () => {
  await page.getByRole('button', { name: /Go to a person, conversation or command/ }).first().click();
  await page.keyboard.type('bolt');
  await sleep(2500);
});

await step('notify', async () => {
  // a message while the app is in the background shows as an Android notification
  adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
  await sleep(1500);
  const body = `Ping from Ravi ${Date.now() % 10000}`;
  execFileSync(process.execPath, [path.join(import.meta.dirname, 'say.mts'), hub.directId, body], { stdio: 'ignore' });
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    if (adb('shell', 'dumpsys', 'notification', '--noredact').includes(body.slice(-4))) return 'notification shown';
  }
  throw new Error('no notification within 30 s');
});

await step('back', async () => {
  await openConv('Site team');
  for (let i = 0; i < 5 && front().startsWith(PKG); i++) { adb('shell', 'input', 'keyevent', 'KEYCODE_BACK'); await sleep(1200); }
  if (front().startsWith(PKG)) throw new Error('Back never left the app');
});

launch();
await close();
for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.step.padEnd(10)} ${r.note}`);
if (layout.length) console.log(`off-screen controls:\n  ${layout.join('\n  ')}`);
if (errors.length) console.log(`page errors (${errors.length}):\n  ${[...new Set(errors)].slice(0, 15).join('\n  ')}`);
console.log(results.every((r) => r.ok) && !errors.length && !layout.length ? 'ANDROID WALK PASSED' : 'ANDROID WALK HAD FAILURES');
