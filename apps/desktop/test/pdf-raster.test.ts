// The pool of PDFium workers, with workers that behave as each test says: one that breaks, one
// that never answers, one that takes too long to start. No real worker runs and no real waiting
// is done: the time limits are given short.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NeedsPdfjs, Raster, alongside, poolSize } from '../src/renderer/pdf/raster.ts';
import { healthy, opens, picture, sleep, until, workers } from './pdf-fakes.ts';
import type { Behaviour, Picture } from './pdf-fakes.ts';

const file = new Uint8Array([37, 80, 68, 70]);
const job = (page = 0) => ({ page, W: 100, H: 100, x: 0, y: 0, w: 100, h: 100, turns: 0 });
const silent: Behaviour = () => {};
const outcome = (p: Promise<unknown>) => p.then(() => 'drawn', (e: Error) => e.message);

test('a pool draws, and keeps to the number of workers the file allows', async () => {
  const { spawn, made } = workers(healthy);
  const pool = (await Raster.open(file, { spawn, cores: 8 }))!;
  assert.ok(pool);
  await until(() => pool.size === 2, 'the second worker');
  assert.equal(made.length, poolSize(file.length, 8));
  const bitmap = await pool.draw(job()).promise as unknown as Picture;
  assert.equal(bitmap.by, 'pdfium');
  pool.destroy();
  assert.ok(made.every((w) => w.terminated));
});

test('a worker that breaks refuses the drawings in hand and waiting, and closes the pool', async () => {
  // the first drawing breaks the worker; with one worker the second is still waiting for it
  const { spawn, made } = workers(opens((w) => w.fail()));
  const pool = (await Raster.open(file, { spawn, cores: 2 }))!;
  const inHand = outcome(pool.draw(job(0)).promise);
  const waiting = outcome(pool.draw(job(1)).promise);
  assert.deepEqual(await Promise.all([inHand, waiting]), ['closed', 'closed']);
  assert.equal(pool.closed, true);
  assert.ok(made.every((w) => w.terminated), 'its workers are stopped');
  assert.equal(await outcome(pool.draw(job(2)).promise), 'closed', 'nothing more is drawn by it');
});

test('a drawing that never comes back is given up after the time allowed, and the pool closed', async () => {
  const { spawn, made } = workers(opens(silent));
  const pool = (await Raster.open(file, { spawn, cores: 2, drawMs: 30 }))!;
  const t0 = Date.now();
  assert.equal(await outcome(pool.draw(job()).promise), 'PDFium did not finish the drawing');
  assert.ok(Date.now() - t0 < 2000, 'not the 30 seconds of the app');
  assert.equal(pool.closed, true);
  assert.equal(made[0].terminated, true);
});

test('a drawing given up by the viewer is not mistaken for a hung worker', async () => {
  let held: (() => void) | null = null;
  const { spawn } = workers(opens((w, q) => { held = () => w.reply({ t: 'drawn', id: q.id, bitmap: picture() }); }));
  const pool = (await Raster.open(file, { spawn, cores: 2, drawMs: 40 }))!;
  const task = pool.draw(job());
  const result = outcome(task.promise);
  task.cancel();
  assert.equal(await result, 'cancelled');
  held!();
  await sleep(80);
  assert.equal(pool.closed, false, 'the worker answered in time: the pool lives');
  pool.destroy();
});

test('a page PDFium would draw wrongly is refused as one for PDF.js, and the pool lives', async () => {
  const { spawn } = workers(opens((w, q) => w.reply(q.page === 0 ? { t: 'error', id: q.id, message: 'Page 1 has a form field', pdfjs: true } : { t: 'error', id: q.id, message: 'Not enough memory for the drawing' })));
  const pool = (await Raster.open(file, { spawn, cores: 2 }))!;
  await assert.rejects(pool.draw(job(0)).promise, (e) => e instanceof NeedsPdfjs && /form field/.test(e.message));
  await assert.rejects(pool.draw(job(1)).promise, (e) => !(e instanceof NeedsPdfjs) && /Not enough memory/.test((e as Error).message));
  assert.equal(pool.closed, false);
  pool.destroy();
});

test('workers too slow to start are tried once more later, and the pool handed over', async () => {
  const { spawn, made } = workers(silent, healthy);
  let late: Raster | null = null;
  const t0 = Date.now();
  const first = await Raster.open(file, { spawn, cores: 2, startMs: 30, retryMs: 40, late: (r) => { late = r; } });
  assert.equal(first, null, 'PDF.js draws meanwhile');
  assert.ok(Date.now() - t0 < 1000, 'the first try is given up at its limit, not after 20 seconds');
  assert.equal(made[0].terminated, true);
  await until(() => late !== null, 'the second try');
  assert.equal(made.length, 2);
  assert.equal(await outcome(late!.draw(job()).promise), 'drawn');
  late!.destroy();
});

test('the second try is made once only, not when nobody wants it, and not for a file PDFium cannot read', async () => {
  // still too slow the second time: no third try
  const slow = workers(silent);
  let got = 0;
  assert.equal(await Raster.open(file, { spawn: slow.spawn, cores: 2, startMs: 20, retryMs: 20, late: () => { got++; } }), null);
  await sleep(150);
  assert.equal(slow.made.length, 2);
  assert.equal(got, 0);
  assert.ok(slow.made.every((w) => w.terminated));

  // the viewer was closed meanwhile
  const closed = workers(silent, healthy);
  assert.equal(await Raster.open(file, { spawn: closed.spawn, cores: 2, startMs: 20, retryMs: 20, late: () => { got++; }, wanted: () => false }), null);
  await sleep(100);
  assert.equal(closed.made.length, 1, 'no worker is started for a viewer that is gone');

  // closed while the second try was starting: the pool is not handed over, its worker is stopped
  const closing = workers(silent, healthy);
  let wanted = true;
  assert.equal(await Raster.open(file, { spawn: closing.spawn, cores: 2, startMs: 20, retryMs: 20, late: () => { got++; }, wanted: () => { const was = wanted; wanted = false; return was; } }), null);
  await until(() => closing.made.length === 2 && closing.made[1].terminated, 'the second worker to be stopped');
  assert.equal(got, 0);

  // a protected or damaged file, or a worker that broke: PDFium is not tried again
  for (const bad of [((w) => w.reply({ t: 'failed', message: 'PDFium could not open the file (4)' })) as Behaviour, ((w) => w.fail()) as Behaviour]) {
    const refused = workers(bad, healthy);
    assert.equal(await Raster.open(file, { spawn: refused.spawn, cores: 2, startMs: 500, retryMs: 20, late: () => { got++; } }), null);
    await sleep(80);
    assert.equal(refused.made.length, 1);
    assert.equal(refused.made[0].terminated, true);
  }
  assert.equal(got, 0);
});

test('when PDF.js cannot open the file, the workers started on it are closed', async () => {
  const { spawn, made } = workers(healthy);
  const raster = Raster.open(file, { spawn, cores: 2 });
  await assert.rejects(alongside(() => raster, async () => { throw new Error('Invalid PDF structure'); }), /Invalid PDF structure/);
  const pool = (await raster)!;
  await until(() => pool.closed, 'the pool to close');
  assert.ok(made.length >= 1 && made[0].terminated);

  // and left alone when it can
  const other = workers(healthy);
  const kept = Raster.open(file, { spawn: other.spawn, cores: 2 });
  assert.equal(await alongside(() => kept, async () => 'opened'), 'opened');
  await sleep(20);
  assert.equal((await kept)!.closed, false);
  (await kept)!.destroy();
});
