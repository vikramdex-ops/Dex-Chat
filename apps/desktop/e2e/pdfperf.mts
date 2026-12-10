// Speed of the PDF viewer on a 6-sheet A2 isometric: opening, paging, zooming and scrolling,
// with how long a page was blank. Prints one JSON line per measure; nothing is asserted except
// that a page in view is never left blank. `node apps/desktop/e2e/pdfperf.mts`
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, sleep, OUT } from './harness.mts';
import { a2Isometrics } from '../../../apps/desktop/test/pdf-fixtures.ts';

const { owner, hub } = await startOffice('pdfperf');
const { app, page } = await launch('priya', 'Priya Raman', { width: 1920, height: 1040 });
// frames must keep coming while the window is behind others, or nothing here can be timed
await app.evaluate(({ BrowserWindow }: any) => { for (const w of BrowserWindow.getAllWindows()) { w.show(); w.focus(); w.webContents.setBackgroundThrottling(false); } });
const file = process.env.PDFPERF_FILE ?? path.join(OUT, 'MM5162-868-PA.pdf');
if (!process.env.PDFPERF_FILE) fs.writeFileSync(file, a2Isometrics(6, Number(process.env.PDFPERF_TEXTS ?? 1400)));
const errors: string[] = [];
page.on('pageerror', (e: Error) => errors.push(e.message));
page.on('console', (m: any) => { if (m.type() === 'error') errors.push(m.text()); if (process.env.PDFPERF_LOG) console.log('[console]', m.type(), m.text().slice(0, 300)); });

/** Runs `act` in the page, then watches frames until the drawing has not changed for `quiet` ms. */
const measure = (name: string, act: string, quiet = 1200) => page.evaluate(async ({ act, quiet }) => {
  const stage = document.querySelector<HTMLElement>('.pdfv-stage')!;
  const keys = () => [...document.querySelectorAll<HTMLElement>('.pdfv-layer > *')].map((c) => `${c.dataset.key}`).sort().join(';');
  const shown = () => {
    const r = stage.getBoundingClientRect();
    const p = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.pdfv-page');
    return !p || !!p.querySelector('.pdfv-layer > *');
  };
  const t0 = performance.now();
  let last = t0, lastChange = t0, first = -1, blank = 0, worst = 0, long = 0, frames = 0, k = keys();
  const done = (new Function('stage', `return (async () => { ${act} })()`))(stage) as Promise<void>;
  let acting = true;
  void done.then(() => { acting = false; });
  await new Promise<void>((res) => {
    const tick = (t: number) => {
      const dt = t - last; last = t; frames++;
      if (dt > worst) worst = dt;
      if (dt > 34) long++;
      if (!shown()) blank += dt; else if (first < 0) first = t - t0;
      const now = keys();
      if (now !== k) { k = now; lastChange = t; }
      if ((!acting && t - lastChange > quiet) || t - t0 > 60000) res(); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return { firstPaintMs: Math.round(first), sharpMs: Math.round(lastChange - t0), blankMs: Math.round(blank), worstFrameMs: Math.round(worst), longFrames: long, frames };
}, { act, quiet }).then((r) => { console.log(JSON.stringify({ name, ...r })); return r; });

const frame = 'await new Promise((r) => requestAnimationFrame(r));';
const click = (label: string) => `document.querySelector('.pdfv [aria-label="${label}"]').click();`;
const zoomTo = async (label: RegExp) => { await page.locator('.pdfv-zoom').click(); };
try {
  const users = (await owner.request('directory.list')).users;
  const priya = users.find((u: any) => u.account.endsWith('priya'))!;
  await owner.request('conv.create', { kind: 'space', name: 'P12513 Iso', members: [priya.id] });
  await page.getByRole('button', { name: /^Spaces/ }).first().click();
  await page.locator('.sb-row', { hasText: 'P12513 Iso' }).click();
  await page.locator('.dock input[type=file]').setInputFiles([file]);
  await page.waitForFunction(() => document.querySelectorAll('.attach-chip.done').length === 1, null, { timeout: 30000 });
  await page.locator('.dock textarea').first().press('Enter');
  await page.locator('.pdf-chip-thumb img').waitFor({ timeout: 30000 });
  await sleep(1500);

  // open: from the click to the first page drawn
  const t0 = Date.now();
  await page.locator('.pdf-chip').getByRole('button', { name: 'View', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.pdfv-layer > *').length > 0, null, { timeout: Number(process.env.PDFPERF_OPEN_MS ?? 60000), polling: 50 });
  console.log(JSON.stringify({ name: 'open: click to first page', firstPaintMs: Date.now() - t0 }));
  await measure('open: until sharp, thumbnails drawn', '', 1500);

  const results: Array<{ blankMs: number }> = [];
  for (const z of ['Fit width', '50%', '100%', '200%']) {
    await page.keyboard.press('Home');
    await sleep(300);
    await page.locator('.pdfv-zoom').click();
    const item = page.getByRole('menuitemradio', { name: new RegExp(`^${z}`) });
    const box = await item.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + 10, box.y + 5);
    await measure(`zoom to ${z}`, `document.querySelectorAll('.pdfv-zoom-menu [role=menuitemradio]').forEach((b) => { if (b.textContent.startsWith(${JSON.stringify(z)})) b.click(); });`);
    for (let n = 2; n <= 4; n++) results.push(await measure(`${z}: next page (${n})`, click('Next page')));
  }
  // steady scrolling through every sheet at 50%, 50 px a frame
  await page.locator('.pdfv-zoom').click();
  await page.getByRole('menuitemradio', { name: /^50%/ }).click();
  await page.keyboard.press('Home');
  await sleep(1500);
  results.push(await measure('50%: scroll through all 6 sheets', `while (stage.scrollTop < stage.scrollHeight - stage.clientHeight - 1) { stage.scrollTop += 50; ${frame} }`));
  // a pinch: 40 Ctrl+wheel steps in, then 40 out, one a frame
  await page.keyboard.press('Home');
  await sleep(800);
  const wheel = (dy: number) => `for (let i = 0; i < 40; i++) { const r = stage.getBoundingClientRect(); stage.dispatchEvent(new WheelEvent('wheel', { deltaY: ${dy}, ctrlKey: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true })); ${frame} }`;
  await measure('Ctrl+wheel zoom in, 40 steps', wheel(-40));
  await measure('Ctrl+wheel zoom out, 40 steps', wheel(40));
  console.log(JSON.stringify({ name: 'errors', errors }));
  if (process.env.PDFPERF_STRICT) {
    assert.equal(results.reduce((n, r) => n + r.blankMs, 0), 0, 'a page in view was blank');
    assert.deepEqual(errors, []);
  }
  console.log('PDFPERF E2E PASSED');
} catch (e) { await page.screenshot({ path: path.join(OUT, 'pdfperf-FAIL.png') }).catch(() => {}); console.log(JSON.stringify({ errors })); throw e; } finally {
  await app.close().catch(() => {});
  owner.disconnect();
  await hub.stop();
}
process.exit(0);
