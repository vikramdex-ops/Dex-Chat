// Which engine draws a sheet, and when it changes: the first page is drawn by PDF.js at once and
// handed to PDFium when its workers are up, a sheet is never part one engine's work and part the
// other's, a failure falls back for its page (or, when the workers are gone, the file) and the
// viewer is told only when the whole file fell back. PDF.js, the workers and the window's
// document are stand-ins (pdf-fakes.ts); the engine is the real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PdfEngine } from '../src/renderer/pdf/engine.ts';
import type { DrawView } from '../src/renderer/pdf/engine.ts';
import { NeedsPdfjs, Raster } from '../src/renderer/pdf/raster.ts';
import { PDF_TO_CSS, planPage } from '../src/renderer/pdf/tiles.ts';
import { FakeLayer, FakePool, fakeDoc, fakeWindow, opens, sleep, until, workers } from './pdf-fakes.ts';

fakeWindow();
const A4 = { w: 595, h: 842 };
const A0 = { w: 2384, h: 3370 };
const view = (pages: number[], part = { x: 0, y: 0, w: 1, h: 1 }): DrawView => ({ scale: PDF_TO_CSS, dpr: 1, rotation: 0, visible: new Map(pages.map((p) => [p, part])) });
/** An engine with these pages attached to sheets of their own. */
async function viewer(sizes: Array<{ w: number; h: number }>, raster?: Promise<Raster | null>, auto = false) {
  const pdfjs = fakeDoc(sizes, auto);
  const eng = new PdfEngine(pdfjs.lib, pdfjs.doc, raster);
  const told: boolean[] = [];
  eng.onFallback = (whole) => told.push(whole);
  const layers = sizes.map(() => new FakeLayer());
  for (let i = 0; i < sizes.length; i++) { await eng.loadInfo(i); eng.attach(i, layers[i] as unknown as HTMLElement, new FakeLayer() as unknown as HTMLElement); }
  return { eng, pdfjs, layers, told };
}
const never = new Promise<Raster | null>(() => {});
/** A promise of a pool, kept by the test: the workers are "still starting" until `up` is called. */
function starting() {
  let up!: (r: Raster | null) => void;
  return { raster: new Promise<Raster | null>((r) => { up = r; }), up };
}

test('the first page is drawn by PDF.js at once, not after the workers have started', async () => {
  const { eng, pdfjs, layers } = await viewer([A4], never);
  eng.update(view([0]));
  await until(() => pdfjs.renders.length === 1, 'PDF.js to be asked');
  pdfjs.renders[0].finish();
  await until(() => layers[0].dataset.sharp === '1', 'the sheet to be drawn');
  assert.deepEqual(layers[0].engines, ['pdfjs']);
  assert.equal(eng.fellBack, false, 'the workers may yet come: nothing is said');
  eng.destroy();
});

test('when the workers come up PDFium takes the sheet over in one go', async () => {
  const pool = new FakePool();
  const { raster, up } = starting();
  const { eng, pdfjs, layers, told } = await viewer([A4], raster);
  eng.update(view([0]));
  await until(() => pdfjs.renders.length === 1);
  pdfjs.renders[0].finish();
  await until(() => layers[0].dataset.sharp === '1');

  up(pool.raster);
  await until(() => pool.open(0).length === 1, 'PDFium to be asked for the sheet');
  // PDF.js's drawing stays up while PDFium draws
  assert.deepEqual(layers[0].engines, ['pdfjs']);
  assert.equal(layers[0].shown.length, 1);
  pool.finish(0);
  await until(() => layers[0].engines.join() === 'pdfium', 'the sheet to change hands');
  assert.equal(layers[0].children.filter((c) => c.tag === 'canvas').length, 1, 'the old drawing is gone');
  assert.equal(layers[0].dataset.sharp, '1');
  assert.equal(pdfjs.renders.length, 1, 'PDF.js was not asked again');
  assert.deepEqual(told, [], 'nothing fell back');
  eng.destroy();
  assert.equal(pool.closed, true);
});

test('a big sheet in tiles is never part one engine and part the other while it changes hands', async () => {
  assert.equal(planPage(A0.w * PDF_TO_CSS, A0.h * PDF_TO_CSS, 1).mode, 'tiled');
  const pool = new FakePool();
  const { raster, up } = starting();
  const { eng, pdfjs, layers } = await viewer([A0], raster, true);
  eng.update(view([0], { x: 0.1, y: 0.1, w: 0.4, h: 0.3 }));
  await until(() => layers[0].dataset.sharp === '1', 'PDF.js to draw the stand-in and the tiles');
  const before = layers[0].shown.length;
  assert.ok(before >= 3, `a stand-in and tiles (${before})`);
  assert.deepEqual(layers[0].engines, ['pdfjs']);

  up(pool.raster);
  // the stand-in comes first, the tiles after it: at every step what is seen is one engine's
  const seen: string[] = [];
  for (let step = 0; step < 50 && layers[0].engines.join() !== 'pdfium'; step++) {
    await sleep(5);
    const next = pool.open(0)[0];
    if (next) { (next as { answered?: boolean }).answered = true; next.done(); }
    await sleep(5);
    seen.push(layers[0].engines.join('+'));
  }
  assert.deepEqual(layers[0].engines, ['pdfium']);
  assert.ok(seen.length >= 2, 'it took more than one drawing');
  assert.ok(seen.every((s) => s === 'pdfjs' || s === 'pdfium'), `never mixed: ${seen.join(', ')}`);
  assert.equal(layers[0].shown.length, before, 'the same stand-in and tiles');
  assert.ok(layers[0].children.every((c) => c.style.visibility !== 'hidden'), 'nothing is left hidden');
  eng.destroy();
});

test('what PDF.js has in hand when the workers come up is dropped and asked of PDFium', async () => {
  const pool = new FakePool();
  const { raster, up } = starting();
  const { eng, pdfjs, layers } = await viewer([A4], raster);
  eng.update(view([0]));
  await until(() => pdfjs.renders.length === 1);
  up(pool.raster);
  await until(() => pool.open(0).length === 1);
  assert.equal(pdfjs.renders[0].cancelled, true);
  pool.finish(0);
  await until(() => layers[0].dataset.sharp === '1');
  assert.deepEqual(layers[0].engines, ['pdfium']);
  eng.destroy();
});

test('one drawing that fails falls back for its sheet only, all of it', async () => {
  const pool = new FakePool();
  const { eng, layers, told } = await viewer([A0, A4], Promise.resolve(pool.raster), true);
  await sleep();
  eng.update({ ...view([0], { x: 0.1, y: 0.1, w: 0.4, h: 0.3 }), visible: new Map([[0, { x: 0.1, y: 0.1, w: 0.4, h: 0.3 }], [1, { x: 0, y: 0, w: 1, h: 1 }]]) });
  // the stand-in of the big sheet is drawn by PDFium; then a region of tiles runs out of memory
  await until(() => pool.open(0).some((a) => a.job.w === a.job.W), 'the stand-in to be asked for');
  pool.open(0).find((a) => a.job.w === a.job.W)!.done();
  await until(() => layers[0].engines.join() === 'pdfium');
  await until(() => pool.open(0).length > 0, 'the tiles to be asked for');
  for (const a of pool.open(0)) a.fail(new Error('Not enough memory for the drawing'));
  await until(() => layers[0].dataset.sharp === '1', 'PDF.js to draw the sheet');
  assert.deepEqual(layers[0].engines, ['pdfjs'], 'PDFium\'s stand-in went with the tiles it could not draw');
  assert.equal(pool.closed, false);
  // the other sheet is still PDFium's
  pool.finish(1);
  await until(() => layers[1].dataset.sharp === '1');
  assert.deepEqual(layers[1].engines, ['pdfium']);
  assert.equal(eng.fellBack, false);
  assert.deepEqual(told, [], 'one sheet is not the whole file');
  // and the sheet stays PDF.js's when it is drawn again
  const asked = pool.asked.length;
  eng.update({ ...view([0], { x: 0.5, y: 0.5, w: 0.4, h: 0.3 }) });
  await until(() => layers[0].dataset.sharp === '1');
  assert.equal(pool.asked.filter((a, k) => k >= asked && a.job.page === 0).length, 0);
  assert.deepEqual(layers[0].engines, ['pdfjs']);
  eng.destroy();
});

test('a page PDFium would draw wrongly goes to PDF.js; the viewer is told only when that is every page', async () => {
  const pool = new FakePool();
  const { eng, layers, told } = await viewer([A4, A4], Promise.resolve(pool.raster), true);
  await sleep();
  eng.update(view([0, 1]));
  await until(() => pool.open().length === 2);
  pool.open(0)[0].fail(new NeedsPdfjs('Page 1 has a form field'));
  await until(() => layers[0].dataset.sharp === '1');
  assert.deepEqual(layers[0].engines, ['pdfjs']);
  assert.deepEqual(told, []);
  pool.open(1)[0].fail(new NeedsPdfjs('Page 2 has a mark-up without its own picture'));
  await until(() => layers[1].dataset.sharp === '1');
  assert.deepEqual(told, [true]);
  assert.equal(eng.fellBack, true);
  eng.destroy();
});

test('a drawing that never returns is given up and the sheet drawn by PDF.js; the whole file has then fallen back', async () => {
  const { spawn, made } = workers(opens(() => { /* says nothing */ }));
  const pool = await Raster.open(new Uint8Array(4), { spawn, cores: 2, drawMs: 40 });
  const { eng, pdfjs, layers, told } = await viewer([A4], Promise.resolve(pool), true);
  await sleep();
  const t0 = Date.now();
  eng.update(view([0]));
  await until(() => made[0].draws.length === 1, 'the worker to be asked');
  assert.equal(pdfjs.renders.length, 0, 'PDFium has the sheet');
  await until(() => layers[0].dataset.sharp === '1', 'PDF.js to draw it');
  assert.ok(Date.now() - t0 < 2000);
  assert.deepEqual(layers[0].engines, ['pdfjs']);
  assert.equal(made[0].terminated, true);
  assert.deepEqual(told, [true]);
  eng.destroy();
});

test('a worker that breaks mid-drawing: the sheet is drawn by PDF.js and the file from then on', async () => {
  const { spawn, made } = workers(opens((w) => w.fail()));
  const pool = await Raster.open(new Uint8Array(4), { spawn, cores: 2 });
  const { eng, layers, told } = await viewer([A4, A4], Promise.resolve(pool), true);
  await sleep();
  eng.update(view([0]));
  await until(() => layers[0].dataset.sharp === '1', 'PDF.js to draw it');
  assert.deepEqual(layers[0].engines, ['pdfjs']);
  assert.deepEqual(told, [true]);
  eng.update(view([0, 1]));
  await until(() => layers[1].dataset.sharp === '1');
  assert.deepEqual(layers[1].engines, ['pdfjs']);
  assert.equal(made[0].draws.length, 1, 'the dead pool is not asked again');
  eng.destroy();
});

test('no workers at all: PDF.js draws, and the viewer is told once', async () => {
  const { eng, layers, told } = await viewer([A4], Promise.resolve(null), true);
  await sleep();
  assert.deepEqual(told, [true]);
  eng.update(view([0]));
  await until(() => layers[0].dataset.sharp === '1');
  assert.deepEqual(layers[0].engines, ['pdfjs']);
  // workers that start on the second try take over, and the line goes
  const pool = new FakePool();
  eng.adopt(pool.raster);
  assert.deepEqual(told, [true, false]);
  await until(() => pool.open(0).length === 1, 'PDFium to be asked');
  pool.finish(0);
  await until(() => layers[0].engines.join() === 'pdfium');
  eng.destroy();
});

test('workers that come up after the viewer has closed are stopped', async () => {
  const pool = new FakePool();
  const { raster, up } = starting();
  const { eng } = await viewer([A4], raster);
  eng.destroy();
  up(pool.raster);
  await sleep();
  assert.equal(pool.closed, true);
});
