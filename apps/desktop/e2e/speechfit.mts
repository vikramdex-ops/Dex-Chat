// The speech model chooser fits its window: at the smallest main window (960 x 620), at 1360 x 900 and
// at 1920 x 1080, no two action buttons overlap, every button sits inside its own column, nothing
// runs past the dialog sideways, the names and descriptions share a line across the columns and the
// lit column is one unbroken band. The more-models list is held to the same. A crop of the
// comparison at the smallest size goes to out/speechfit/<DEX_SHOT_TAG or "after">-960x620.png.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startOffice, launch, sleep, OUT } from './harness.mts';

const SHOTS = path.join(OUT, 'speechfit');
fs.mkdirSync(SHOTS, { recursive: true });
const TAG = process.env.DEX_SHOT_TAG || 'after';
const SIZES: Array<[number, number]> = [[960, 620], [1360, 900], [1920, 1080]];

/** Every fault found in the open chooser, as text (empty when it fits). */
const faults = (page: any) => page.evaluate(() => {
  const out: string[] = [];
  const r = (e: Element) => e.getBoundingClientRect();
  const dlg = document.querySelector('.smc') as HTMLElement;
  if (dlg.scrollWidth > dlg.clientWidth + 1) out.push(`dialog scrolls sideways (${dlg.scrollWidth} > ${dlg.clientWidth})`);
  const body = dlg.querySelector('.smc-body') as HTMLElement;
  const box = r(body), padL = parseFloat(getComputedStyle(body).paddingLeft), padR = parseFloat(getComputedStyle(body).paddingRight);
  const inner = { left: box.left + padL - 1, right: box.right - padR + 1 };
  // the comparison may scroll inside itself, but no cell spills out of its own box
  const scroller = dlg.querySelector('.smc-grid') as HTMLElement | null;
  const visible = scroller ? r(scroller) : null;
  if (visible && (visible.left < inner.left || visible.right > inner.right)) out.push(`the comparison runs past the dialog's padding (${Math.round(visible.left)}-${Math.round(visible.right)} vs ${Math.round(inner.left)}-${Math.round(inner.right)})`);
  for (const c of dlg.querySelectorAll<HTMLElement>('.smc-col, .smc-label, .smc-item > *')) {
    if (c.scrollWidth > c.clientWidth + 1) out.push(`"${c.innerText.slice(0, 30)}" is wider than its cell`);
  }
  const acts = [...dlg.querySelectorAll('.smc-acts .smc-col > *, .smc-item-act > *')];
  acts.forEach((a, i) => {
    const b = r(a), cell = r(a.parentElement!);
    if (b.left < cell.left - .5 || b.right > cell.right + .5) out.push(`"${(a as HTMLElement).innerText}" leaves its column (${Math.round(b.left)}-${Math.round(b.right)} in ${Math.round(cell.left)}-${Math.round(cell.right)})`);
    if ((!scroller || getComputedStyle(scroller).overflowX === 'visible') && (b.left < inner.left || b.right > inner.right)) out.push(`"${(a as HTMLElement).innerText}" runs past the dialog`);
    acts.slice(i + 1).forEach((o) => {
      const c = r(o);
      if (b.left < c.right - .5 && c.left < b.right - .5 && b.top < c.bottom - .5 && c.top < b.bottom - .5) out.push(`"${(a as HTMLElement).innerText}" overlaps "${(o as HTMLElement).innerText}"`);
    });
  });
  if (dlg.querySelector('.smc-heads')) {
    for (const sel of ['.smc-heads .smc-tag', '.smc-heads b', '.smc-heads .smc-blurb']) {
      const tops = [...dlg.querySelectorAll(sel)].map((e) => Math.round(r(e).top));
      if (Math.max(...tops) - Math.min(...tops) > 1) out.push(`${sel} not on one line: ${tops.join(', ')}`);
    }
    const lit = [...dlg.querySelectorAll('.smc-col.in-use')].map(r);
    lit.slice(1).forEach((b, i) => {
      const a = lit[i];
      if (Math.abs(b.top - a.bottom) > .5 || Math.abs(b.left - a.left) > .5 || Math.abs(b.width - a.width) > .5) out.push(`the lit column breaks between rows ${i} and ${i + 1}`);
    });
  }
  return out;
});

await startOffice('speechfit');
const { app, page } = await launch('priya', 'Priya Raman', { width: 960, height: 620 });
const bad: string[] = [];
try {
  await page.keyboard.press('Control+,');
  const sec = page.locator('section', { hasText: 'Speech model' }).first();
  await sec.waitFor({ timeout: 15000 });
  await sec.scrollIntoViewIfNeeded();
  await sec.getByRole('button', { name: /Moonshine Base/ }).click();
  await page.locator('.smc-grid').waitFor();
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    await sleep(700);
    const f = await faults(page);
    console.log(`${w}x${h} comparison: ${f.length ? f.join(' | ') : 'fits'}`);
    bad.push(...f.map((x) => `${w}x${h} comparison: ${x}`));
    if (w === 960) {
      await page.locator('.smc-acts').scrollIntoViewIfNeeded();
      await sleep(300);
      const b = await page.locator('.smc').boundingBox();
      await page.screenshot({ path: path.join(SHOTS, `${TAG}-960x620.png`), clip: b, scale: 'css', type: 'png' });
    }
    await page.locator('.smc-more').click();
    await page.locator('.smc-list').waitFor();
    await sleep(500);
    const m = await faults(page);
    console.log(`${w}x${h} more models: ${m.length ? m.join(' | ') : 'fits'}`);
    bad.push(...m.map((x) => `${w}x${h} more models: ${x}`));
    await page.locator('.smc-head').getByRole('button', { name: 'Back to the main models' }).click();
    await page.locator('.smc-grid').waitFor();
  }
  assert.deepEqual(bad, [], 'the chooser fits at every size');
  console.log('SPEECHFIT E2E PASSED');
} finally {
  await app.close().catch(() => {});
}
process.exit(0);
