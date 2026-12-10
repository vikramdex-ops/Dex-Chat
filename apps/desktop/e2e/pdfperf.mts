// Speed of the PDF viewer on a 6-sheet A2 isometric: opening, paging, zooming and scrolling,
// with how long a page was blank. Prints one JSON line per measure; nothing is asserted except
// that a page in view is never left blank. `node apps/desktop/e2e/pdfperf.mts`
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, sleep, OUT } from './harness.mts';
import { a2Isometrics, makePdf } from '../../../apps/desktop/test/pdf-fixtures.ts';

const { owner, hub } = await startOffice('pdfperf');
const { app, page } = await launch('priya', 'Priya Raman', { width: 1920, height: 1040 });
// frames must keep coming while the window is behind others, or nothing here can be timed
await app.evaluate(({ BrowserWindow }: any) => { for (const w of BrowserWindow.getAllWindows()) { w.show(); w.focus(); w.webContents.setBackgroundThrottling(false); } });
const file = process.env.PDFPERF_FILE ?? path.join(OUT, 'MM5162-868-PA.pdf');
if (!process.env.PDFPERF_FILE) fs.writeFileSync(file, a2Isometrics(6, Number(process.env.PDFPERF_TEXTS ?? 1400)));
const errors: string[] = [];
page.on('pageerror', (e: Error) => errors.push(e.message));
page.on('console', (m: any) => { if (m.type() === 'error') errors.push(m.text()); if (process.env.PDFPERF_LOG && m.text().startsWith('PDFT')) console.log('[console]', m.type(), m.text().slice(0, 300)); });

/**
 * Runs `act` in the page and watches every frame. firstPaintMs: something of the sheet at the
 * middle of the view is on screen; sharpMs: the last frame on which that sheet was not yet drawn
 * at this zoom (0 when it was sharp all along); doneMs, with `until`: when that became true.
 */
const measure = (name: string, act: string, until = '', quiet = 700) => page.evaluate(async ({ act, until, quiet }) => {
  const stage = document.querySelector<HTMLElement>('.pdfv-stage')!;
  const mid = () => { const r = stage.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.pdfv-page')?.querySelector<HTMLElement>('.pdfv-layer') ?? null; };
  const cond = until ? new Function('stage', `return (${until});`) : null;
  const t0 = performance.now();
  let last = t0, first = -1, unsharp = t0, everUnsharp = false, blank = 0, worst = 0, long = 0, frames = 0, done = -1;
  const run = (new Function('stage', `return (async () => { ${act} })()`))(stage) as Promise<void>;
  let acting = true;
  void run.then(() => { acting = false; });
  await new Promise<void>((res) => {
    const tick = (t: number) => {
      const dt = t - last; last = t; frames++;
      if (frames > 1) { if (dt > worst) worst = dt; if (dt > 34) long++; }
      const layer = mid();
      if (layer && !layer.childElementCount) blank += dt; else if (first < 0) first = t - t0;
      if (!layer || layer.dataset.sharp !== '1') { unsharp = t; everUnsharp = true; }
      if (cond && done < 0 && cond(stage)) done = t - t0;
      if ((!acting && t - unsharp > quiet && (!cond || done >= 0)) || t - t0 > 60000) res(); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return { firstPaintMs: Math.round(first), sharpMs: everUnsharp ? Math.round(unsharp - t0 + 16) : 0, ...(cond ? { doneMs: Math.round(done) } : {}), blankMs: Math.round(blank), worstFrameMs: Math.round(worst), longFrames: long, frames };
}, { act, until, quiet }).then((r) => { console.log(JSON.stringify({ name, ...r })); return r; });

/** Memory of the whole app (every process), in MB, after asking the window to collect what it can. */
const memory = async (label: string) => {
  await sleep(1500);
  const mb = await app.evaluate(({ app: a }: any) => Math.round(a.getAppMetrics().reduce((n: number, p: any) => n + p.memory.workingSetSize, 0) / 1024));
  console.log(JSON.stringify({ name: `memory: ${label}`, appMB: mb }));
};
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

  await memory('before opening');
  if (process.env.PDFPERF_MEM_ONLY) {
    // works on any build: open, look at every sheet, close
    await page.locator('.pdf-chip').getByRole('button', { name: 'View', exact: true }).click();
    await page.locator('.pdfv [aria-label="Next page"]').waitFor({ timeout: 120000 });
    await sleep(4000);
    for (let n = 0; n < 5; n++) { await page.locator('.pdfv [aria-label="Next page"]').click(); await sleep(Number(process.env.PDFPERF_MEM_WAIT ?? 2500)); }
    await memory('open, all sheets seen');
    await page.locator('.pdfv [aria-label="Close"]').click();
    await sleep(4000);
    await memory('closed again');
    console.log('PDFPERF E2E PASSED');
    await app.close(); owner.disconnect(); await hub.stop(); process.exit(0);
  }
  // open: from the click to the first page on screen, and to that page sharp, timed inside the window
  const open = await page.evaluate(async () => {
    const btn = [...document.querySelectorAll<HTMLElement>('.pdf-chip button')].find((b) => b.textContent?.trim() === 'View' || b.getAttribute('aria-label')?.startsWith('View'))!;
    const t0 = performance.now();
    btn.click();
    let first = -1, sharp = -1, tools = -1, worst = 0, last = t0;
    await new Promise<void>((res) => {
      const tick = (t: number) => {
        if (t - last > worst) worst = t - last;
        last = t;
        const layer = document.querySelector<HTMLElement>('.pdfv-layer');
        if (first < 0 && layer?.childElementCount) first = t - t0;
        if (tools < 0 && document.querySelector('.pdfv [aria-label="Next page"]')) tools = t - t0;
        if (sharp < 0 && layer?.dataset.sharp === '1') sharp = t - t0;
        if ((first >= 0 && sharp >= 0 && tools >= 0) || t - t0 > 120000) res(); else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    return { firstPaintMs: Math.round(first), toolbarMs: Math.round(tools), sharpMs: Math.round(sharp), worstFrameMs: Math.round(worst) };
  });
  console.log(JSON.stringify({ name: 'open: click to first page', ...open }));
  await page.waitForFunction(() => /text|scan/i.test(document.querySelector('.pdfv-kind')?.textContent ?? '') || !document.querySelector('.pdfv-meta'), null, { timeout: 60000 }).catch(() => {});
  console.log(JSON.stringify({ name: 'label', text: await page.locator('.pdfv-kind').innerText().catch(() => '(none)') }));
  await sleep(2500);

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
  // the other tools: rotate, select text, find
  await page.locator('.pdfv-zoom').click();
  await page.getByRole('menuitemradio', { name: /^Fit page/ }).click();
  await page.keyboard.press('Home');
  await sleep(1500);
  await measure('rotate', click('Rotate'));
  await measure('rotate back (3 more turns)', `for (let i = 0; i < 3; i++) { ${click('Rotate')} ${frame} }`);
  await measure('select text: tool on to text selectable', click('Select text'), `!!document.elementFromPoint(stage.getBoundingClientRect().left + stage.clientWidth / 2, stage.getBoundingClientRect().top + stage.clientHeight / 2)?.closest('.pdfv-page')?.querySelector('.textLayer span')`);
  await measure('select text: next page', click('Next page'), `!!document.elementFromPoint(stage.getBoundingClientRect().left + stage.clientWidth / 2, stage.getBoundingClientRect().top + stage.clientHeight / 2)?.closest('.pdfv-page')?.querySelector('.textLayer span')`);
  await page.keyboard.press('h');
  const q = process.env.PDFPERF_QUERY ?? 'MM5162';
  await measure('find: open the bar', click('Find in this PDF'), `document.activeElement?.getAttribute('aria-label') === 'Find in this PDF'`);
  await measure(`find: type "${q}" to matches shown`, `const i = document.querySelector('.pdfv-find input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(q)}); i.dispatchEvent(new Event('input', { bubbles: true }));`, `/of [0-9]|No matches/.test(document.querySelector('.pdfv-count')?.textContent ?? '')`);
  console.log(JSON.stringify({ name: 'find result', text: await page.locator('.pdfv-count').innerText().catch(() => '') }));
  await measure('find: next match', click('Next match'), `!!document.querySelector('.pdfv-hit.on')`);
  await memory('open, after every measure');
  await page.keyboard.press('Escape');
  await page.locator('.pdfv [aria-label="Close"]').click();
  await sleep(3000);
  await memory('closed again');
  // a PDF with no text says so, and its search and text tools are off
  const bare = path.join(OUT, 'Site scan.pdf');
  fs.writeFileSync(bare, makePdf([1, 2].map(() => ({ w: 595, h: 842, ops: '1 w 60 60 475 722 re S 100 100 m 400 700 l S\n' }))));
  await page.locator('.dock input[type=file]').setInputFiles([bare]);
  await page.waitForFunction(() => document.querySelectorAll('.attach-chip.done').length === 1, null, { timeout: 30000 });
  await page.locator('.dock textarea').first().press('Enter');
  const card = page.locator('.pdf-chip', { hasText: 'Site scan' });
  await card.locator('.pdf-chip-thumb img').waitFor({ timeout: 30000 });
  await card.getByRole('button', { name: 'View', exact: true }).click();
  await page.locator('.pdfv-kind.scan').waitFor({ timeout: 30000 });
  assert.equal(await page.locator('.pdfv [aria-label="Select text"]').isDisabled(), true);
  await page.locator('.pdfv [aria-label="Find in this PDF"]').click();
  console.log(JSON.stringify({ name: 'no-text PDF', label: await page.locator('.pdfv-kind').innerText(), find: await page.locator('.pdfv-find-none').innerText() }));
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
