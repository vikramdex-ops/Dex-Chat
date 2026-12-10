// Stand-ins for the PDF viewer's tests: PDFium workers that answer as told (or not at all), a
// PDF.js document whose drawings finish when the test says, and just enough of a window's
// document for the engine to place canvases. No real worker, WebAssembly or canvas is used.
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { PdfLib } from '../src/renderer/pdf/pdfjs.ts';
import type { RasterReply, RasterRequest } from '../src/renderer/pdf/pdfium.worker.ts';
import type { Raster, RasterJob, RasterTask } from '../src/renderer/pdf/raster.ts';

export const sleep = (ms = 5) => new Promise<void>((r) => setTimeout(r, ms));
/** Wait until `ok` holds (two seconds at most). */
export async function until(ok: () => boolean, what = 'the condition'): Promise<void> {
  for (const end = Date.now() + 2000; Date.now() < end;) { if (ok()) return; await sleep(5); }
  throw new Error(`Timed out waiting for ${what}`);
}

// ---------------------------------------------------------------- PDFium workers
export interface Picture { by: string; closed: boolean; close(): void }
export const picture = (by = 'pdfium'): Picture => ({ by, closed: false, close() { this.closed = true; } });
type DrawRequest = Extract<RasterRequest, { t: 'draw' }>;
/** What a fake worker does with a message: answer through `w.reply`, break through `w.fail`, or say nothing. */
export type Behaviour = (w: FakeWorker, q: RasterRequest) => void;

export class FakeWorker {
  onmessage: ((e: { data: RasterReply }) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  readonly draws: DrawRequest[] = [];
  private readonly behave: Behaviour;
  constructor(behave: Behaviour) { this.behave = behave; }
  postMessage(q: RasterRequest): void { if (q.t === 'draw') this.draws.push(q); this.behave(this, q); }
  terminate(): void { this.terminated = true; }
  reply(r: RasterReply | { t: 'drawn'; id: number; bitmap: Picture }): void { setTimeout(() => { if (!this.terminated) this.onmessage?.({ data: r as RasterReply }); }, 0); }
  fail(): void { setTimeout(() => { if (!this.terminated) this.onerror?.(); }, 0); }
}
/** Opens the file and draws every page asked for. */
export const healthy: Behaviour = (w, q) => (q.t === 'open' ? w.reply({ t: 'opened', count: 1 }) : w.reply({ t: 'drawn', id: q.id, bitmap: picture() }));
/** Opens the file; a drawing is answered by `draw` (which may say nothing). */
export const opens = (draw: (w: FakeWorker, q: DrawRequest) => void): Behaviour => (w, q) => (q.t === 'open' ? w.reply({ t: 'opened', count: 1 }) : draw(w, q));
/** A `spawn` for Raster.open that hands out workers with these behaviours in turn (the last one again after that), and keeps them. */
export function workers(...behaviours: Behaviour[]): { spawn: () => Worker; made: FakeWorker[] } {
  const made: FakeWorker[] = [];
  return { made, spawn: () => { const w = new FakeWorker(behaviours[Math.min(made.length, behaviours.length - 1)]); made.push(w); return w as unknown as Worker; } };
}

/** A pool the test answers by hand: every drawing asked of it waits in `asked`. */
export class FakePool {
  size = 2;
  closed = false;
  readonly asked: Array<{ job: RasterJob; done: (by?: string) => void; fail: (e: Error) => void; cancelled: boolean }> = [];
  draw(job: RasterJob): RasterTask {
    let entry!: FakePool['asked'][number];
    const promise = new Promise<ImageBitmap>((resolve, reject) => { entry = { job, cancelled: false, done: (by = 'pdfium') => resolve(picture(by) as unknown as ImageBitmap), fail: reject }; });
    this.asked.push(entry);
    return { promise, cancel: () => { if (!entry.cancelled) { entry.cancelled = true; entry.fail(new Error('cancelled')); } } };
  }
  destroy(): void { this.closed = true; }
  get raster(): Raster { return this as unknown as Raster; }
  /** Drawings asked for and not yet answered or given up. */
  open(page?: number) { return this.asked.filter((a) => !a.cancelled && !(a as { answered?: boolean }).answered && (page === undefined || a.job.page === page)); }
  /** Answer everything waiting (of one page, if given). */
  finish(page?: number, by = 'pdfium'): number { const now = this.open(page); for (const a of now) { (a as { answered?: boolean }).answered = true; a.done(by); } return now.length; }
}

// ---------------------------------------------------------------- a window's document
export interface FakeCanvas { tag: string; width: number; height: number; className: string; style: Record<string, string>; dataset: Record<string, string>; by?: string; parent: FakeLayer | null; [k: string]: unknown }
export class FakeLayer {
  readonly children: FakeCanvas[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  appendChild(c: FakeCanvas): void { c.parent?.take(c); c.parent = this; this.children.push(c); }
  prepend(c: FakeCanvas): void { c.parent?.take(c); c.parent = this; this.children.unshift(c); }
  take(c: FakeCanvas): void { const at = this.children.indexOf(c); if (at >= 0) this.children.splice(at, 1); c.parent = null; }
  replaceChildren(): void { this.children.length = 0; }
  /** Canvases on the sheet that can be seen. */
  get shown(): FakeCanvas[] { return this.children.filter((c) => c.tag === 'canvas' && c.style.visibility !== 'hidden'); }
  /** Which engines drew what can be seen of this sheet. */
  get engines(): string[] { return [...new Set(this.shown.map((c) => c.by ?? 'nothing'))].sort(); }
}
function element(tag: string): FakeCanvas {
  const el: FakeCanvas = {
    tag, width: 0, height: 0, className: '', style: {}, dataset: {}, parent: null,
    classList: { contains: (c: string) => el.className.split(' ').includes(c) },
    setAttribute() {}, remove() { el.parent?.take(el); },
    // PDFium's picture is handed to the canvas whole; PDF.js draws through `render` (see fakeDoc); the small copy for the page strip is not made here
    getContext: (kind: string) => (kind === 'bitmaprenderer' ? { transferFromImageBitmap(b: Picture) { el.by = b.by; } } : null),
    toBlob(cb: (b: Blob | null) => void) { cb(null); },
  };
  return el;
}
/** Give the engine a `document` and a `createImageBitmap` to work with (a tile cut from a region keeps the region's engine). */
export function fakeWindow(): void {
  const g = globalThis as Record<string, unknown>;
  g.document = { createElement: element };
  g.createImageBitmap = async (b: Picture) => picture(b.by);
}

// ---------------------------------------------------------------- PDF.js
export interface FakeRender { page: number; canvas: FakeCanvas; cancelled: boolean; finish(): void }
/**
 * A document of `sizes.length` pages. Its drawings wait in `renders` until the test finishes
 * them, or finish by themselves with `auto`.
 */
export function fakeDoc(sizes: Array<{ w: number; h: number }>, auto = false) {
  const renders: FakeRender[] = [];
  let destroyed = false;
  const doc = {
    numPages: sizes.length,
    loadingTask: { destroy: async () => { destroyed = true; } },
    getPage: async (n: number) => ({
      rotate: 0, view: [0, 0, sizes[n - 1].w, sizes[n - 1].h], userUnit: 1, recordedBBoxes: null,
      getViewport: ({ scale }: { scale: number }) => ({ width: sizes[n - 1].w * scale, height: sizes[n - 1].h * scale }),
      cleanup() {},
      render({ canvas }: { canvas: FakeCanvas }) {
        let r!: FakeRender;
        const promise = new Promise<void>((resolve, reject) => {
          r = { page: n - 1, canvas, cancelled: false, finish: () => { if (r.cancelled) return; canvas.by = 'pdfjs'; resolve(); } };
          (r as unknown as { reject: (e: Error) => void }).reject = reject;
        });
        renders.push(r);
        if (auto) setTimeout(r.finish, 0);
        return { promise, cancel: () => { if (r.cancelled) return; r.cancelled = true; (r as unknown as { reject: (e: Error) => void }).reject(new Error('cancelled')); } };
      },
    }),
  };
  return { doc: doc as unknown as PDFDocumentProxy, lib: {} as PdfLib, renders, get destroyed() { return destroyed; }, waiting: () => renders.filter((r) => !r.cancelled && r.canvas.by !== 'pdfjs') };
}
