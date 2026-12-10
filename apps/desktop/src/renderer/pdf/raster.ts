// The pool of PDFium workers that draw a document's pages (see pdfium.worker.ts). Each worker
// holds its own copy of the file, so the pool is small and shrinks for big files. A drawing
// already started cannot be stopped (PDFium draws in one go): its picture is thrown away.
import type { PdfSource } from './pdfjs.ts';
import type { RasterReply, RasterRequest } from './pdfium.worker.ts';

/** `over`: draw at this multiple and scale down in the worker (a small picture of dense linework, see pdfium.worker.ts). */
export interface RasterJob { page: number; W: number; H: number; x: number; y: number; w: number; h: number; turns: number; over?: number; /** Lower goes first among drawings waiting for a worker (the sheet in view before one drawn ahead). */ prio?: number }
export interface RasterTask { promise: Promise<ImageBitmap>; cancel(): void }

/** How many workers draw a file of this size: each keeps a copy of it. */
export const poolSize = (bytes: number, cores = 4): number => Math.max(1, Math.min(bytes > 150e6 ? 1 : 2, cores - 1));

interface Unit { worker: Worker; busy: boolean; pages: number[] }
interface Waiting { job: RasterJob; resolve: (b: ImageBitmap) => void; reject: (e: Error) => void; cancelled: boolean }

export class Raster {
  private readonly units: Unit[] = [];
  private readonly waiting: Waiting[] = [];
  private readonly pending = new Map<number, Waiting>();
  private seq = 0;
  private dead = false;
  /** Workers drawing now or about to: the engine runs this many drawings at once. */
  get size(): number { return this.units.length; }

  private constructor(first: Unit) {
    this.add(first);
  }

  private add(u: Unit): void {
    u.worker.onmessage = (e: MessageEvent<RasterReply>) => {
      const r = e.data;
      if (r.t !== 'drawn' && r.t !== 'error') return;
      const p = this.pending.get(r.id);
      this.pending.delete(r.id);
      u.busy = false;
      if (r.t === 'drawn') { if (!p || p.cancelled || this.dead) r.bitmap.close(); else p.resolve(r.bitmap); } else if (p && !p.cancelled) p.reject(new Error(r.message));
      this.pump();
    };
    this.units.push(u);
    this.pump();
  }

  /** Start the workers on a file. Null when PDFium cannot open it (protected, damaged) or workers cannot start: the caller draws with PDF.js. */
  static async open(src: PdfSource): Promise<Raster | null> {
    try {
      const data = src instanceof Blob ? await src.arrayBuffer() : src instanceof Uint8Array ? src.slice().buffer : src.slice(0);
      const wasm = new URL('./pdfjs/pdfium.wasm', location.href).href;
      const n = poolSize(data.byteLength, navigator.hardwareConcurrency || 4);
      const start = (bytes: ArrayBuffer) => new Promise<Unit | null>((resolve) => {
        const worker = new Worker(new URL('./pdfium.worker.ts', import.meta.url), { type: 'module', name: 'pdf-pdfium' });
        worker.onmessage = (e: MessageEvent<RasterReply>) => { if (e.data.t === 'opened') resolve({ worker, busy: false, pages: [] }); else { worker.terminate(); resolve(null); } };
        worker.onerror = () => { worker.terminate(); resolve(null); };
        worker.postMessage({ t: 'open', wasm, data: bytes } satisfies RasterRequest, [bytes]);
      });
      // the first worker says whether PDFium can read the file at all; the rest start behind it
      const first = await start(n > 1 ? data.slice(0) : data);
      if (!first) return null;
      const raster = new Raster(first);
      for (let k = 1; k < n; k++) void start(k < n - 1 ? data.slice(0) : data).then((u) => { if (!u) return; if (raster.dead) { u.worker.terminate(); return; } raster.add(u); });
      return raster;
    } catch { return null; }
  }

  /** Draw a region of a page. Asked in the order wanted: the caller keeps its own priorities. */
  draw(job: RasterJob): RasterTask {
    let w!: Waiting;
    const promise = new Promise<ImageBitmap>((resolve, reject) => { w = { job, resolve, reject, cancelled: false }; });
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
      const { prio: _prio, ...job } = w.job;
      unit.worker.postMessage({ t: 'draw', id, ...job } satisfies RasterRequest);
    }
  }

  destroy(): void {
    this.dead = true;
    for (const w of this.waiting.splice(0)) w.reject(new Error('closed'));
    // drawings a worker had in hand are never coming back
    for (const w of this.pending.values()) if (!w.cancelled) w.reject(new Error('closed'));
    this.pending.clear();
    for (const u of this.units) u.worker.terminate();
  }
}
