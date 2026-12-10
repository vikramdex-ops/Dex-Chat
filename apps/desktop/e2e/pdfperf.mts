// Speed of the PDF viewer on a 6-sheet A2 drawing: opening, paging, zooming, scrolling, rotating,
// selecting text and searching. One JSON line a measure. The file is the one named by PDFPERF_FILE,
// or a GENERATED test sheet (its first line of output says which: the two are never to be mixed up).
// A real file's name and path are never printed: this repository is public. Name it with PDFPERF_LABEL.
//   shown   a canvas with pixels, or a decoded picture in the page's own proportions, covers the
//           middle of the view (frame by frame, inside the window)
//   pixels  the same asked of the screen: the window is captured over and over and the ink on the
//           sheet in view counted (to the nearest capture, about 50 ms)
//   sharp   the sheet in view is drawn from the document at this zoom
// Fails if a sheet in view was blank, if the pixels took over two seconds, or on any console error.
//   node apps/desktop/e2e/pdfperf.mts          PDFPERF_FILE=<a real pdf>   PDFPERF_MEM_ONLY=1
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, sleep, OUT } from './harness.mts';
import { a2Isometrics, makePdf } from '../../../apps/desktop/test/pdf-fixtures.ts';

const { owner, hub } = await startOffice('pdfperf');
const { app, page } = await launch('priya', 'Priya Raman', { width: 1920, height: 1040 });
// frames must keep coming while the window is behind others, or nothing here can be timed
await app.evaluate(({ BrowserWindow }: any) => { for (const w of BrowserWindow.getAllWindows()) { w.show(); w.focus(); w.webContents.setBackgroundThrottling(false); } });
const file = process.env.PDFPERF_FILE ?? path.join(OUT, 'Generated test sheet A2.pdf');
console.log(JSON.stringify({ name: 'source', file: process.env.PDFPERF_FILE ? `real file: ${process.env.PDFPERF_LABEL ?? `(unnamed, ${Math.round(fs.statSync(file).size / 1e6)} MB)`}` : 'GENERATED test sheet (not a real drawing)', build: process.env.DEX_DESKTOP ? 'other build (DEX_DESKTOP)' : 'this branch' }));
if (!process.env.PDFPERF_FILE) fs.writeFileSync(file, a2Isometrics(6, Number(process.env.PDFPERF_TEXTS ?? 1400)));
const errors: string[] = [];
page.on('pageerror', (e: Error) => { errors.push(e.message); if (process.env.PDFPERF_LOG) console.log('STACK', (e.stack ?? '').split(String.fromCharCode(10)).slice(0, 14).join(' | ')); });
page.on('console', (m: any) => { if (m.type() === 'error') errors.push(m.text()); if (process.env.PDFPERF_LOG && m.text().startsWith('PDFT')) console.log('[console]', m.type(), m.text().slice(0, 300)); });

/**
 * Runs `act` in the page and watches every frame. firstPaintMs: something of the sheet at the
 * middle of the view is on screen; sharpMs: the last frame on which that sheet was not yet drawn
 * at this zoom (0 when it was sharp all along); doneMs, with `until`: when that became true.
 */
/** Is the middle of the view (cx, cy) covered by something really drawn: a canvas with pixels, or a decoded picture not out of proportion. */
const PAINTED = `
  if (!layer) return false;
  for (const el of layer.querySelectorAll('canvas, img')) {
    const r = el.getBoundingClientRect();
    if (cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) continue;
    if (el.tagName === 'CANVAS') { if (el.width > 1 && el.height > 1) return true; continue; }
    if (!el.complete || !el.naturalWidth || !el.offsetHeight) continue;
    if (Math.abs((el.offsetWidth / el.offsetHeight) / (el.naturalWidth / el.naturalHeight) - 1) < 0.03) return true;
  }
  return false;`;
const measure = (name: string, act: string, until = '', quiet = 700) => page.evaluate(async ({ act, until, quiet, PAINTED }) => {
  const stage = document.querySelector<HTMLElement>('.pdfv-stage')!;
  const painted = new Function('layer', 'cx', 'cy', PAINTED) as (l: Element | null, x: number, y: number) => boolean;
  const centre = () => { const r = stage.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] as const; };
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
      if (layer && !painted(layer, ...centre())) blank += dt; else if (layer && first < 0) first = t - t0;
      if (!layer || layer.dataset.sharp !== '1') { unsharp = t; everUnsharp = true; }
      if (cond && done < 0 && cond(stage)) done = t - t0;
      if ((!acting && t - unsharp > quiet && (!cond || done >= 0)) || t - t0 > 60000) res(); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return { firstPaintMs: Math.round(first), sharpMs: everUnsharp ? Math.round(unsharp - t0 + 16) : 0, ...(cond ? { doneMs: Math.round(done) } : {}), blankMs: Math.round(blank), worstFrameMs: Math.round(worst), longFrames: long, frames };
}, { act, until, quiet, PAINTED }).then((r) => { console.log(JSON.stringify({ name, ...r })); return r; });

/** Memory of the whole app (every process), in MB, after asking the window to collect what it can. */
const memory = async (label: string) => {
  await sleep(1500);
  const mb = await app.evaluate(({ app: a }: any) => Math.round(a.getAppMetrics().reduce((n: number, p: any) => n + p.memory.workingSetSize, 0) / 1024));
  console.log(JSON.stringify({ name: `memory: ${label}`, appMB: mb }));
};
/** The part of the sheet at the middle of the view that is on screen, which page it is and whether it is sharp. */
const inView = () => page.evaluate(() => {
  const stage = document.querySelector<HTMLElement>('.pdfv-stage');
  if (!stage) return null;
  const s = stage.getBoundingClientRect();
  const el = document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2)?.closest<HTMLElement>('.pdfv-page');
  if (!el) return { page: 0, sharp: false, rect: null };
  const r = el.getBoundingClientRect();
  const x = Math.max(r.left, s.left) + 2, y = Math.max(r.top, s.top) + 2, x2 = Math.min(r.right, s.right - 18) - 2, y2 = Math.min(r.bottom, s.bottom - 18) - 2;
  return { page: Number(document.querySelector<HTMLInputElement>('.pdfv [aria-label="Go to page"]')?.value ?? 0), sharp: el.querySelector<HTMLElement>('.pdfv-layer')?.dataset.sharp === '1', rect: x2 - x > 40 && y2 - y > 40 ? { x: Math.round(x), y: Math.round(y), width: Math.round(x2 - x), height: Math.round(y2 - y) } : null };
});
/** How much of that part of the screen is not paper white, from a capture of the window. */
const ink = (rect: { x: number; y: number; width: number; height: number }) => app.evaluate(async ({ BrowserWindow }: any, r: any) => {
  const b = (await BrowserWindow.getAllWindows()[0].webContents.capturePage(r)).toBitmap();
  let n = 0, all = 0;
  for (let i = 0; i < b.length; i += 12) { all++; if (b[i] + b[i + 1] + b[i + 2] < 720) n++; }
  return all ? n / all : 0;
}, rect);
const pixelRuns: Array<{ name: string; pixelsMs: number; blankCaptures: number }> = [];
/**
 * Timed from the screen itself. `act` runs in the page; the window is then captured again and
 * again. pixelsMs: the first capture with at least half the ink the sheet ends up with (of
 * `want`, the page that should be in view, when given). blankCaptures: captures of a sheet in
 * view holding under a fifth of it.
 */
const pixels = async (name: string, act: string, want = 0) => {
  const t0 = Date.now();
  const run = page.evaluate(`(async () => { const stage = document.querySelector('.pdfv-stage'); ${act} })()`).catch(() => {});
  const got: Array<{ at: number; page: number; ink: number; sharp: boolean }> = [];
  let sharpAt = -1;
  while (Date.now() - t0 < 20000) {
    const v = await inView();
    if (!v || !v.rect) continue;
    const n = await ink(v.rect);
    const at = Date.now() - t0;
    got.push({ at, page: v.page, ink: n, sharp: v.sharp });
    if (v.sharp && (!want || v.page === want)) { if (sharpAt < 0) sharpAt = at; } else sharpAt = -1;
    if (sharpAt >= 0 && at - sharpAt > 500) break;
  }
  await run;
  const end = got[got.length - 1]?.ink ?? 0;
  const on = got.filter((g) => !want || g.page === want);
  const r = { name, firstCaptureMs: on[0]?.at ?? -1, anyInkMs: on.find((g) => g.ink >= end * 0.2)?.at ?? -1, pixelsMs: on.find((g) => g.ink >= end * 0.5)?.at ?? -1, sharpMs: sharpAt, blankCaptures: on.filter((g) => g.ink < end * 0.2).length, captures: on.length, endInk: Number(end.toFixed(4)) };
  console.log(JSON.stringify(r));
  pixelRuns.push(r);
  return r;
};
const frame = 'await new Promise((r) => requestAnimationFrame(r));';
const click = (label: string) => `document.querySelector('.pdfv [aria-label="${label}"]').click();`;
/** The hard cases, straight after opening: nothing has had time to be drawn ahead. Timed from the screen, so they run on any build. */
const hard = async () => {
  const pages = await page.locator('.pdfv-thumb').count();
  if (pages >= 5) {
    await pixels('hard: thumbnail jump to an unseen page (5)', `document.querySelector('.pdfv-thumb[data-thumb="4"]').click();`, 5);
    await pixels('hard: End, to the last page', `stage.focus(); stage.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));`, pages);
    await page.keyboard.press('Home');
    await pixels('hard: Next page 5 times in 5 frames', `for (let i = 0; i < 5; i++) { ${click('Next page')} ${frame} }`, 6);
    await page.locator('.pdfv-zoom').click();
    await page.getByRole('menuitemradio', { name: /^200%/ }).click();
    await page.keyboard.press('Home');
    await pixels('hard: 200%, thumbnail jump (4)', `document.querySelector('.pdfv-thumb[data-thumb="3"]').click();`, 4);
    await page.keyboard.press('Home');
    await pixels('hard: 200%, fling through the file (60 frames)', `for (let i = 0; i < 60; i++) { stage.scrollTop += stage.scrollHeight / 70; ${frame} }`);
  }
};
const zoomTo = async (label: RegExp) => { await page.locator('.pdfv-zoom').click(); };
try {
  const users = (await owner.request('directory.list')).users;
  const priya = users.find((u: any) => u.account.endsWith('priya'))!;
  await owner.request('conv.create', { kind: 'space', name: 'P12513 Iso', members: [priya.id] });
  await page.getByRole('button', { name: /^Spaces/ }).first().click();
  await page.locator('.sb-row', { hasText: 'P12513 Iso' }).click();
  await page.locator('.dock input[type=file]').setInputFiles([file]);
  await page.waitForFunction(() => document.querySelectorAll('.attach-chip.done').length === 1, null, { timeout: 300000 });
  await page.locator('.dock textarea').first().press('Enter');
  // a file too big for a card picture (over 40 MB) has none: say so and go on
  const carded = await page.locator('.pdf-chip-thumb img').waitFor({ timeout: Number(process.env.PDFPERF_CARD_MS ?? 30000) }).then(() => true, () => false);
  console.log(JSON.stringify({ name: 'card', picture: carded, sizeMB: Math.round(fs.statSync(file).size / 1e6) }));
  await sleep(1500);

  await memory('before opening');
  if (process.env.PDFPERF_ALIGN) {
    // The words a reader selects lie on the words drawn: on a file with one line of text, the box of
    // its text-layer run is where the ink is, and the bands above and below it are empty. PDFPERF_ZOOM
    // gives the window the pixel ratio of a scaled Windows display (1.5 for 150%).
    const zoom = Number(process.env.PDFPERF_ZOOM ?? 1);
    await app.evaluate(({ BrowserWindow }: any, z: number) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(z), zoom);
    await page.locator('.pdf-chip').first().click();
    await page.waitForFunction(() => (document.querySelector('.pdfv-page .pdfv-layer') as HTMLElement | null)?.dataset.sharp === '1', null, { timeout: 60000 });
    await page.evaluate(click('Select text'));
    await page.waitForSelector('.pdfv .textLayer span', { state: 'attached', timeout: 30000 });
    await sleep(800);
    const box = await page.evaluate(() => { const r = [...document.querySelectorAll('.pdfv .textLayer span')].find((x) => (x.textContent ?? '').trim().length > 5)!.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, ratio: devicePixelRatio }; });
    // capturePage takes the window's own points: the page's CSS pixels times the zoom
    const at = (dy: number) => ink({ x: Math.round(box.x * zoom), y: Math.round((box.y + dy * box.height) * zoom), width: Math.round(box.width * zoom), height: Math.round(box.height * zoom) });
    const on = await at(0), above = await at(-1.6), below = await at(1.6);
    const right = await ink({ x: Math.round((box.x + box.width + 4) * zoom), y: Math.round(box.y * zoom), width: Math.round(40 * zoom), height: Math.round(box.height * zoom) });
    console.log(JSON.stringify({ name: 'text layer on the picture', pixelRatio: box.ratio, inkInTheBox: +on.toFixed(3), above: +above.toFixed(3), below: +below.toFixed(3), rightOfIt: +right.toFixed(3) }));
    assert.ok(on > 0.05 && above < 0.01 && below < 0.01 && right < 0.05, 'the selectable words lie on the drawn words');
    console.log('PDFPERF E2E PASSED');
    await app.close();
    process.exit(0);
  }
  if (process.env.PDFPERF_HARD_ONLY) {
    // open and the hard cases, from the screen alone: the same on any build
    await pixels('open: click to the pixels of page 1', `[...document.querySelectorAll('.pdf-chip button')].find((b) => b.textContent.trim() === 'View').click();`, 1);
    await hard();
    await memory('open, after the hard cases');
    console.log(JSON.stringify({ name: 'label', text: await page.locator('.pdfv-kind').innerText().catch(() => '(none)'), pages: await page.locator('.pdfv-thumb').count(), errors }));
    console.log('PDFPERF E2E PASSED');
    await app.close(); owner.disconnect(); await hub.stop(); process.exit(0);
  }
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
  const open = await page.evaluate(async (PAINTED) => {
    const painted = new Function('layer', 'cx', 'cy', PAINTED) as (l: Element | null, x: number, y: number) => boolean;
    const btn = [...document.querySelectorAll<HTMLElement>('.pdf-chip button')].find((b) => b.textContent?.trim() === 'View' || b.getAttribute('aria-label')?.startsWith('View'))!;
    const t0 = performance.now();
    btn.click();
    let first = -1, sharp = -1, tools = -1, worst = 0, last = t0;
    await new Promise<void>((res) => {
      const tick = (t: number) => {
        if (t - last > worst) worst = t - last;
        last = t;
        const layer = document.querySelector<HTMLElement>('.pdfv-layer');
        const sr = document.querySelector('.pdfv-stage')?.getBoundingClientRect();
        if (first < 0 && layer && sr && painted(layer, sr.left + sr.width / 2, Math.min(sr.top + sr.height / 2, layer.getBoundingClientRect().bottom - 20))) first = t - t0;
        if (tools < 0 && document.querySelector('.pdfv [aria-label="Next page"]')) tools = t - t0;
        if (sharp < 0 && layer?.dataset.sharp === '1') sharp = t - t0;
        if ((first >= 0 && sharp >= 0 && tools >= 0) || t - t0 > 120000) res(); else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    return { cardPictureShownMs: Math.round(first), toolbarMs: Math.round(tools), documentPageSharpMs: Math.round(sharp), worstFrameMs: Math.round(worst) };
  }, PAINTED);
  console.log(JSON.stringify({ name: 'open: click to first page', ...open }));
  await page.waitForFunction(() => /text|scan/i.test(document.querySelector('.pdfv-kind')?.textContent ?? '') || !document.querySelector('.pdfv-meta'), null, { timeout: 60000 }).catch(() => {});
  console.log(JSON.stringify({ name: 'label', text: await page.locator('.pdfv-kind').innerText().catch(() => '(none)') }));
  await hard();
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
  // a quarter turn: the sheet's box is turned, and what is drawn in it is not stretched
  const turned = await page.evaluate(() => {
    const l = document.querySelector<HTMLElement>('.pdfv-layer')!;
    const c = l.querySelector('canvas');
    const i = l.querySelector<HTMLImageElement>('img.pdfv-preview');
    return { box: l.offsetWidth / l.offsetHeight, canvas: c ? c.width / c.height : 0, img: i ? (i.offsetHeight / i.offsetWidth) / (i.naturalHeight / i.naturalWidth) : 1, imgBox: i ? i.getBoundingClientRect().width / l.getBoundingClientRect().width : 1 };
  });
  console.log(JSON.stringify({ name: 'rotate: proportions', ...turned }));
  assert.ok(Math.abs(turned.img - 1) < 0.03 && Math.abs(turned.imgBox - 1) < 0.03, 'the turned picture fills the turned sheet, unstretched');
  if (turned.canvas) assert.ok(Math.abs(turned.canvas / turned.box - 1) < 0.03, 'the canvas has the turned sheet\'s proportions');
  await measure('rotate back (3 more turns)', `for (let i = 0; i < 3; i++) { ${click('Rotate')} ${frame} }`);
  await measure('select text: tool on to text selectable', click('Select text'), `!!document.elementFromPoint(stage.getBoundingClientRect().left + stage.clientWidth / 2, stage.getBoundingClientRect().top + stage.clientHeight / 2)?.closest('.pdfv-page')?.querySelector('.textLayer span')`);
  await measure('select text: next page', click('Next page'), `!!document.elementFromPoint(stage.getBoundingClientRect().left + stage.clientWidth / 2, stage.getBoundingClientRect().top + stage.clientHeight / 2)?.closest('.pdfv-page')?.querySelector('.textLayer span')`);
  // text chosen with the tool stays chosen, and stays copyable, when the Hand tool is taken up again
  const picked = await page.evaluate(() => {
    const span = [...document.querySelectorAll('.pdfv .textLayer span')].find((x) => (x.textContent ?? '').trim().length > 2);
    if (!span) return '';
    const range = document.createRange();
    range.selectNodeContents(span);
    const sel = getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    return sel.toString();
  });
  assert.ok(picked.length > 2, 'text on the sheet can be selected');
  await page.keyboard.press('h');
  await sleep(400);
  assert.equal(await page.evaluate(() => !getSelection()?.isCollapsed), true, 'the selection survives going back to the Hand tool');
  await page.locator('.pdfv [aria-label="Copy text"]').click();
  await sleep(300);
  assert.equal((await app.evaluate(({ clipboard }: any) => clipboard.readText())).trim(), picked.trim(), 'Copy text copies what was selected, not the whole page');
  await page.evaluate(() => getSelection()?.removeAllRanges());
  await sleep(400);
  assert.equal(await page.locator('.pdfv .textLayer span').count(), 0, 'no text layer is kept once nothing is selected');
  console.log(JSON.stringify({ name: 'select text: behaviour', selectedChars: picked.length, keptInHandTool: true }));
  const q = process.env.PDFPERF_QUERY ?? 'DEMO';
  await measure('find: open the bar', click('Find in this PDF'), `document.activeElement?.getAttribute('aria-label') === 'Find in this PDF'`);
  await measure(`find: typed to matches shown`, `const i = document.querySelector('.pdfv-find input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(q)}); i.dispatchEvent(new Event('input', { bubbles: true }));`, `/of [0-9]|No matches/.test(document.querySelector('.pdfv-count')?.textContent ?? '')`);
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
  assert.equal(results.reduce((n, r) => n + r.blankMs, 0), 0, 'a sheet in view was blank');
  for (const r of pixelRuns) assert.ok(r.pixelsMs >= 0 && r.pixelsMs < 2000, `${r.name}: pixels on screen within two seconds (${r.pixelsMs} ms)`);
  assert.deepEqual(errors, []);
  console.log('PDFPERF E2E PASSED');
} catch (e) { await page.screenshot({ path: path.join(OUT, 'pdfperf-FAIL.png') }).catch(() => {}); console.log(JSON.stringify({ errors })); throw e; } finally {
  await app.close().catch(() => {});
  owner.disconnect();
  await hub.stop();
}
process.exit(0);
