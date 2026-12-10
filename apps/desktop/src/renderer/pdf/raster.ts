// The pool of PDFium workers that draw a document's pages (see pdfium.worker.ts). Each worker
// holds its own copy of the file, so the pool is small and shrinks for big files. A drawing
// already started cannot be stopped (PDFium draws in one go): its picture is thrown away.
import type { PdfSource } from './pdfjs.ts';
import type { RasterReply, RasterRequest } from './pdfium.worker.ts';

/** `over`: draw at this multiple and scale down in the worker (a small picture of dense linework, see pdfium.worker.ts). */
export interface RasterJob { page: number; W: number; H: number; x: number; y: number; w: number; h: number; turns: number; over?: number; /** Lower goes first among drawings waiting for a worker (the sheet in view before one drawn ahead). */ prio?: number }
export interface RasterTask { promise: Promise<ImageBitmap>; cancel(): void }
/** The page is one PDFium would draw wrongly (a form field, a font not in the file): PDF.js draws it. */
export class NeedsPdfjs extends Error {}
/** A worker that has not opened the file in this long is given up. */
const START_MS = 20_000;
/** A drawing a worker has not finished in this long: the worker is taken for hung and the pool is closed. */
const DRAW_MS = 30_000;
/** After the first worker ran out of time to start (a loaded PC), the workers are tried once more this much later. */
const RETRY_MS = 30_000;

export interface RasterOptions {
  /** Makes one worker (the tests give their own). */
  spawn?: () => Worker;
  cores?: number;
  startMs?: number;
  drawMs?: number;
  retryMs?: number;
  /** Given the pool when it started on the second try, after the first ran out of time. Without it there is no second try. */
  late?: (r: Raster) => void;
  /** Is a pool still wanted? Asked before the second try and when it is up. */
  wanted?: () => boolean;
}

/**
 * Open the file with PDF.js (`open`) while PDFium's workers start on it. When PDF.js cannot open
 * it there is nothing for the workers to draw: they are closed, and the failure is passed on.
 */
export async function alongside<T>(raster: () => Promise<Raster | null>, open: () => Promise<T>): Promise<T> {
  try { return await open(); } catch (e) { void raster().then((r) => r?.destroy()); throw e; }
}

/** How many workers draw a file of this size: each keeps a copy of it. */
export const poolSize = (bytes: number, cores = 4): number => Math.max(1, Math.min(bytes > 150e6 ? 1 : 2, cores - 1));

interface Unit { worker: Worker; busy: boolean; pages: number[] }
interface Waiting { job: RasterJob; resolve: (b: ImageBitmap) => void; reject: (e: Error) => void; cancelled: boolean; late?: ReturnType<typeof setTimeout> }

export class Raster {
  private readonly units: Unit[] = [];
  private readonly waiting: Waiting[] = [];
  private readonly pending = new Map<number, Waiting>();
  private seq = 0;
  private dead = false;
  /** Workers drawing now or about to: the engine runs this many drawings at once. */
  get size(): number { return this.units.length; }

  private readonly drawMs: number;

  private constructor(first: Unit, drawMs: number) {
    this.drawMs = drawMs;
    this.add(first);
  }

  private add(u: Unit): void {
    u.worker.onmessage = (e: MessageEvent<RasterReply>) => {
      const r = e.data;
      if (r.t !== 'drawn' && r.t !== 'error') return;
      const p = this.pending.get(r.id);
      this.pending.delete(r.id);
      u.busy = false;
      clearTimeout(p?.late);
      if (r.t === 'drawn') { if (!p || p.cancelled || this.dead) r.bitmap.close(); else p.resolve(r.bitmap); } else if (p && !p.cancelled) p.reject(r.pdfjs ? new NeedsPdfjs(r.message) : new Error(r.message));
      this.pump();
    };
    // a worker that dies takes the pool with it: its drawings are refused, and the viewer draws with PDF.js
    u.worker.onerror = () => this.destroy();
    this.units.push(u);
    this.pump();
  }

  /** Start the workers on a file. Null when PDFium cannot open it (protected, damaged) or workers cannot start: the caller draws with PDF.js. */
  static async open(src: PdfSource, opts: RasterOptions = {}): Promise<Raster | null> {
    try {
      // a Blob goes to the workers as it is: no copy of the file is made in this window
      const blob = src instanceof Blob ? src : new Blob([src as BlobPart]);
      const n = poolSize(blob.size, opts.cores ?? (navigator.hardwareConcurrency || 4));
      const spawn = opts.spawn ?? (() => new Worker(new URL('./pdfium.worker.ts', import.meta.url), { type: 'module', name: 'pdf-pdfium' }));
      /** A worker with the file open; 'late' when it did not say so in time; null when PDFium cannot read the file or the worker broke. */
      const start = () => new Promise<Unit | 'late' | null>((resolve) => {
        const worker = spawn();
        const late = setTimeout(() => { worker.terminate(); resolve('late'); }, opts.startMs ?? START_MS);
        worker.onmessage = (e: MessageEvent<RasterReply>) => { clearTimeout(late); if (e.data.t === 'opened') resolve({ worker, busy: false, pages: [] }); else { worker.terminate(); resolve(null); } };
        worker.onerror = () => { clearTimeout(late); worker.terminate(); resolve(null); };
        worker.postMessage({ t: 'open', data: blob } satisfies RasterRequest);
      });
      // the first worker says whether PDFium can read the file at all; the rest start behind it
      const pool = (first: Unit): Raster => {
        const raster = new Raster(first, opts.drawMs ?? DRAW_MS);
        for (let k = 1; k < n; k++) void start().then((u) => { if (!u || u === 'late') return; if (raster.dead) { u.worker.terminate(); return; } raster.add(u); });
        return raster;
      };
      const first = await start();
      if (first === 'late') {
        // a PC too busy to start a worker in time is not a file PDFium cannot read: once more, later, and PDF.js draws meanwhile
        const { late, wanted = () => true } = opts;
        if (late) setTimeout(() => { if (wanted()) void start().then((u) => { if (!u || u === 'late') return; if (wanted()) late(pool(u)); else u.worker.terminate(); }); }, opts.retryMs ?? RETRY_MS);
        return null;
      }
      return first ? pool(first) : null;
    } catch { return null; }
  }

  /** Draw a region of a page. Asked in the order wanted: the caller keeps its own priorities. */
  draw(job: RasterJob): RasterTask {
    let w!: Waiting;
    const promise = new Promise<ImageBitmap>((resolve, reject) => { w = { job, resolve, reject, cancelled: false }; });
    if (this.dead) { queueMicrotask(() => w.reject(new Error('closed'))); return { promise, cancel: () => {} }; }
    this.waiting.push(w);
    this.pump();
    return {
      promise,
      cancel: () => {
        if (w.cancelled) return;
        w.cancelled = true;
        const at = this.waiting.indexOf(w);
        if (at >= 0) this.waiting.splice(at, 1);
        w.reject(new Error('cancelled'));
      },
    };
  }

  private pump(): void {
    while (!this.dead && this.waiting.length) {
      const w = this.waiting.reduce((best, x) => ((x.job.prio ?? 0) < (best.job.prio ?? 0) ? x : best));
      // a worker that has the page loaded already, if one is free
      const free = this.units.filter((u) => !u.busy);
      const unit = free.find((u) => u.pages.includes(w.job.page)) ?? free[0];
      if (!unit) return;
      this.waiting.splice(this.waiting.indexOf(w), 1);
      unit.busy = true;
      unit.pages = [w.job.page, ...unit.pages.filter((p) => p !== w.job.page)].slice(0, 3);
      const id = ++this.seq;
      this.pending.set(id, w);
      // a worker that hangs says nothing: its drawing is refused, and the pool closed (PDF.js draws from then on)
      w.late = setTimeout(() => { if (this.pending.get(id) !== w) return; this.pending.delete(id); if (!w.cancelled) w.reject(new Error('PDFium did not finish the drawing')); this.destroy(); }, this.drawMs);
      const { prio: _prio, ...job } = w.job;
      unit.worker.postMessage({ t: 'draw', id, ...job } satisfies RasterRequest);
    }
  }

  /** True once the pool is closed or a worker has died: nothing more is drawn here. */
  get closed(): boolean { return this.dead; }

  destroy(): void {
    if (this.dead) return;
    this.dead = true;
    for (const w of this.waiting.splice(0)) w.reject(new Error('closed'));
    // drawings a worker had in hand are never coming back
    for (const w of this.pending.values()) { clearTimeout(w.late); if (!w.cancelled) w.reject(new Error('closed')); }
    this.pending.clear();
    for (const u of this.units) u.worker.terminate();
  }
}
