// Draws a PDF's pages into the viewer, outside React. A page in view gets one canvas when it is
// small enough on screen, or a low-resolution base plus tiles over what is in view (tiles.ts);
// new resolutions are drawn beside the old and swapped in when ready, so zooming never flashes
// white. Every canvas is counted against a pixel budget, and pages that leave the view are
// emptied, so memory stays bounded however big the sheet and however far it is zoomed. Each page
// in view also gets PDF.js's text layer while text is being selected, and its text, for search.
// A page is never blank once it has been drawn: a small picture of it (the same one the page
// strip shows) is kept for the whole document and put down the moment the page comes near the
// view, and whole-page canvases of pages that left the view are kept, within the budget, to be
// put straight back.
import type { PDFDocumentProxy, PDFPageProxy, RenderTask, TextLayer } from 'pdfjs-dist';
import type { PdfLib } from './pdfjs.ts';
import { NeedsPdfjs, type Raster, type RasterJob, type RasterTask } from './raster.ts';
import { PIXEL_BUDGET, evict, evictLru, nextJob, planPage, previewBox, rotatedSize, tilesAt, tilesFor } from './tiles.ts';
import type { Rect, Size } from './tiles.ts';
import { pageText } from './textsearch.ts';
import type { PageText, TextRun } from './textsearch.ts';

export interface PageInfo {
  /** Size in points as the page is meant to be seen (its own rotation and user unit applied). */
  size: Size;
  /** The page's own rotation (degrees). */
  rotate: number;
  /** The page's box [x0, y0, x1, y1] in PDF units (search highlights are placed against it). */
  view: number[];
  userUnit: number;
}

/** The view to draw: CSS pixels per point, the screen's pixel ratio, the reader's rotation, and for each page near the view the part in view as fractions of the (rotated) page. */
export interface DrawView { scale: number; dpr: number; rotation: number; visible: Map<number, Rect>; /** Pages just outside the view, drawn ahead when they fit one canvas. */ near?: number[] }

type TextContent = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;

interface Drawn { key: string; canvas: HTMLCanvasElement; pixels: number; needed: boolean; lastUsed: number; page: number; whole: boolean }
interface Job { key: string; page: number; prio: number; keep?: boolean; cancelled?: boolean; preempted?: boolean; task?: RenderTask | null; run: (job: Job) => Promise<void> }
interface Slot { layer: HTMLElement; text: HTMLElement; textLayer?: TextLayer; textGen: number; preview?: HTMLImageElement; previewRot?: number }

const CONCURRENCY = 2;
/** With PDFium every drawing the view needs is handed over at once: its pool keeps the order, and a page's tiles go as one region. */
const RASTER_CONCURRENCY = 16;
/** Tiles asked for together are drawn as one region up to this many pixels. */
const TILE_REGION_MAX_PX = 24_000_000;
type TileBatch = Array<{ what: RasterJob; resolve: (b: ImageBitmap) => void; reject: (e: Error) => void; cancelled: boolean; cancel?: () => void }>;
/** A whole page no bigger than this (longer side, pixels) is drawn by PDFium at twice its size and scaled down. */
const OVERSAMPLE_PX = 1050;
/** A whole sheet that takes longer than this to draw (a scanned or very dense one) is not drawn before it is looked at. */
const AHEAD_MAX_MS = 500;
/** Small pictures of pages kept for one document (about 80 KB each as JPEG; freed when the viewer closes). */
const THUMBS_KEPT = 120;
/** Whole-page canvases kept for pages out of view, in device pixels (about 48 MB of RGBA), inside PIXEL_BUDGET. */
const KEPT_OUT_OF_VIEW = 12_000_000;
/** Pages whose text stays in memory after the whole file has been read once; the rest is read again when searched. */
const TEXTS_KEPT = 60;
/** Longer side of a page's small picture, in pixels: sharp in the page strip, a soft stand-in on the sheet. */
const PREVIEW_PX = 1000;
/** Ends the key of a canvas PDF.js drew before PDFium's workers came up: it is shown until PDFium's own replace it. */
const BY_PDFJS = '|pdfjs';
export class PdfEngine {
  readonly doc: PDFDocumentProxy;
  readonly count: number;
  private readonly lib: PdfLib;
  private readonly infos: Array<PageInfo | null>;
  private readonly proxies = new Map<number, Promise<PDFPageProxy>>();
  private readonly slots = new Map<number, Slot>();
  private readonly drawn = new Map<string, Drawn>();
  private readonly wanted = new Map<number, Set<string>>();
  private queue: Job[] = [];
  private readonly running = new Map<string, Job>();
  private readonly texts = new Map<number, Promise<{ content: TextContent; text: PageText }>>();
  private readonly thumbs = new Map<string, Promise<string>>();
  private readonly thumbUrls = new Map<string, string>();
  private readonly thumbWait = new Map<string, (url: string) => void>();
  private readonly capturing = new Map<string, Promise<void>>();
  /** Pictures handed in from outside (the message's own first page): not this engine's to free. */
  private readonly lent = new Set<string>();
  /** How long a whole sheet has been taking to draw, in ms (a running average). */
  private cost = 0;
  /** Pages whose picture the page strip is showing right now. */
  private readonly held = new Map<number, number>();
  /** The rotation each page's drawing operations were boxed at (PDF.js records them once a page). */
  private readonly boxRot = new Map<number, number>();
  private textOn = false;
  private clock = 0;
  private last: DrawView | null = null;
  private dead = false;
  /** Called after something new is drawn (the viewer's status, and tests). */
  onDrawn: (() => void) | null = null;

  /** PDFium's workers, when the file opened in them: they draw; PDF.js reads the text, and draws when they cannot. */
  private raster: Raster | null = null;
  private rasterReady: Promise<Raster | null> | null = null;
  private readonly tileBatches = new Map<string, TileBatch>();
  /** Pages PDFium would draw wrongly: drawn by PDF.js. */
  private readonly pdfjsPages = new Set<number>();
  /** Pages in view that PDF.js had drawn when PDFium's workers came up: PDFium's drawings of them stay hidden until all are there. */
  private readonly taking = new Set<number>();
  private slow = false;
  /** Told when the whole file starts or stops being drawn by PDF.js alone (see `fellBack`). */
  onFallback: ((whole: boolean) => void) | null = null;

  constructor(lib: PdfLib, doc: PDFDocumentProxy, raster?: Promise<Raster | null>) {
    void raster?.then((r) => { if (r) this.adopt(r); else { this.rasterReady = null; this.tell(); } });
    this.rasterReady = raster ?? null;
    this.lib = lib;
    this.doc = doc;
    this.count = doc.numPages;
    this.infos = Array.from({ length: doc.numPages }, () => null);
  }

  /**
   * True when none of this file is PDFium's to draw: its workers did not start or have closed, or
   * every page is one it would draw wrongly. One page drawn by PDF.js among others is not it.
   */
  get fellBack(): boolean {
    return !this.rasterReady && (!this.raster || this.raster.closed || this.pdfjsPages.size >= this.count);
  }

  private tell(): void {
    const now = this.fellBack;
    if (now === this.slow || this.dead) return;
    this.slow = now;
    this.onFallback?.(now);
  }

  /**
   * PDFium's workers are up: they draw from here on. Nothing waits for them: until now PDF.js has
   * been drawing. What it has in hand for the view is dropped and asked again of PDFium; what it
   * has put on a sheet in view stays there until PDFium has drawn all that sheet needs, and the
   * sheet then changes hands in one go, so it is never part one engine's work and part the other's.
   */
  adopt(r: Raster): void {
    if (this.dead || this.raster) { r.destroy(); return; }
    this.raster = r;
    this.rasterReady = null;
    for (const j of [...this.running.values()]) if (!j.keep) { j.cancelled = true; j.task?.cancel(); this.running.delete(j.key); }
    for (const d of [...this.drawn.values()]) {
      if (this.pdfjsPages.has(d.page)) continue;
      if (!this.slots.has(d.page)) { this.drop(d.key); continue; }
      this.drawn.delete(d.key);
      d.key = `${d.key}${BY_PDFJS}`;
      this.drawn.set(d.key, d);
      this.taking.add(d.page);
    }
    this.tell();
    if (this.last) this.update(this.last);
  }

  page(i: number): Promise<PDFPageProxy> {
    let p = this.proxies.get(i);
    if (!p) { p = this.doc.getPage(i + 1); this.proxies.set(i, p); p.catch(() => this.proxies.delete(i)); }
    return p;
  }

  info(i: number): PageInfo | null { return this.infos[i] ?? null; }

  async loadInfo(i: number): Promise<PageInfo> {
    const have = this.infos[i];
    if (have) return have;
    const p = await this.page(i);
    const vp = p.getViewport({ scale: 1, rotation: p.rotate });
    const info: PageInfo = { size: { w: vp.width, h: vp.height }, rotate: p.rotate, view: [...p.view], userUnit: p.userUnit || 1 };
    this.infos[i] = info;
    return info;
  }

  /** Every page's size, a few at a time (a long set of drawings need not wait for all). */
  async loadAllInfo(onBatch: () => void): Promise<void> {
    for (let i = 0; i < this.count && !this.dead; i += 8) {
      await Promise.all(Array.from({ length: Math.min(8, this.count - i) }, (_, k) => this.loadInfo(i + k).catch(() => null)));
      onBatch();
    }
  }

  // ---------------------------------------------------------------- pages in view
  attach(i: number, layer: HTMLElement, text: HTMLElement): void {
    if (this.dead) return;
    const prev = this.slots.get(i);
    if (prev && prev.layer === layer) return;
    if (prev) this.detach(i);
    const slot: Slot = { layer, text, textGen: 0 };
    this.slots.set(i, slot);
    this.touch(String(i));
    this.showPreview(i, slot);
    // what was drawn of this page the last time it was in view
    for (const d of this.drawn.values()) if (d.page === i) layer.appendChild(d.canvas);
    if (this.textOn) void this.buildText(i, slot);
  }

  detach(i: number): void {
    const slot = this.slots.get(i);
    if (!slot) return;
    this.slots.delete(i);
    this.wanted.delete(i);
    slot.textGen++;
    slot.textLayer?.cancel();
    slot.text.replaceChildren();
    slot.preview?.remove();
    delete slot.layer.dataset.sharp;
    // the whole-page canvas waits, out of the document, for the page to come back; tiles go
    for (const d of [...this.drawn.values()]) if (d.page === i) { if (d.whole && !d.key.endsWith(BY_PDFJS)) { d.canvas.remove(); d.needed = false; } else this.drop(d.key); }
    for (const j of this.queue) if (j.page === i && !j.keep) j.cancelled = true;
    this.queue = this.queue.filter((j) => !j.cancelled);
    for (const j of this.running.values()) if (j.page === i && !j.keep) { j.cancelled = true; j.task?.cancel(); }
    this.budget();
    this.release(i);
  }

  /** The text layer is built only while text is being selected: thousands of spans a page that would otherwise be laid out again at every zoom step. */
  setTextLayers(on: boolean): void {
    if (this.textOn === on) return;
    this.textOn = on;
    for (const [i, slot] of this.slots) {
      if (on) void this.buildText(i, slot);
      else { slot.textGen++; slot.textLayer?.cancel(); slot.textLayer = undefined; slot.text.replaceChildren(); }
    }
  }

  /** The page's first picture, already drawn elsewhere (for the message's card): on screen before the file is even parsed. */
  seedPreview(i: number, url: string): void {
    const key = String(i);
    if (this.kept(key)) return;
    this.storePreview(key, url);
    this.lent.add(key);
  }

  /** Put the page's small picture under whatever is drawn, turned the reader's way, so the sheet is never blank. */
  private showPreview(i: number, slot: Slot): void {
    const url = this.thumbUrls.get(String(i));
    if (!url) { if (slot.preview) { slot.preview.remove(); slot.preview = undefined; } return; }
    const rot = (((this.last?.rotation ?? 0) % 360) + 360) % 360;
    if (slot.preview?.src === url && slot.previewRot === rot) return;
    const img = slot.preview ?? document.createElement('img');
    if (!slot.preview) {
      img.className = 'pdfv-preview';
      img.alt = '';
      img.draggable = false;
      img.decoding = 'sync';
      img.src = url;
      slot.preview = img;
      slot.layer.prepend(img);
    } else if (img.src !== url) img.src = url;
    slot.previewRot = rot;
    const info = this.infos[i];
    Object.assign(img.style, { ...previewBox(info ? info.size.w / info.size.h : 1, rot), transformOrigin: '0 0' });
  }

  /** Keep a small picture of a page from a canvas that has just been drawn (no second drawing of the page), the page's own way up. */
  private keepPreview(i: number, rotation: number, canvas: HTMLCanvasElement): void {
    const key = String(i);
    if (this.kept(key) || this.capturing.has(key) || Math.max(canvas.width, canvas.height) < PREVIEW_PX / 2) return;
    const rot = ((rotation % 360) + 360) % 360;
    const f = Math.min(1, PREVIEW_PX / Math.max(canvas.width, canvas.height));
    const w = Math.max(1, Math.round(canvas.width * f));
    const h = Math.max(1, Math.round(canvas.height * f));
    const small = document.createElement('canvas');
    small.width = rot % 180 ? h : w;
    small.height = rot % 180 ? w : h;
    const ctx = small.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(small.width / 2, small.height / 2);
    ctx.rotate((-rot * Math.PI) / 180);
    ctx.drawImage(canvas, -w / 2, -h / 2, w, h);
    // a thumbnail asked for meanwhile waits for this rather than drawing the page again
    this.capturing.set(key, new Promise<void>((done) => small.toBlob((blob) => {
      small.width = 0;
      small.height = 0;
      this.capturing.delete(key);
      if (blob && !this.dead && !this.kept(key)) this.storePreview(key, URL.createObjectURL(blob));
      done();
    }, 'image/jpeg', 0.85)));
  }

  /** Has this page a picture of its own drawing? The card's small picture, lent for the first frame, does not count: a real one replaces it. */
  private kept(key: string): boolean {
    return this.thumbUrls.has(key) && !this.lent.has(key);
  }

  private storePreview(key: string, url: string): void {
    this.lent.delete(key);
    this.thumbUrls.set(key, url);
    // the least recently shown go first, and never one that is on screen (a sheet near the view, or in the page strip)
    const inUse = (k: string) => k === key || this.slots.has(Number(k)) || (this.held.get(Number(k)) ?? 0) > 0;
    for (const old of evictLru([...this.thumbUrls.keys()], inUse, THUMBS_KEPT)) {
      if (!this.lent.delete(old)) URL.revokeObjectURL(this.thumbUrls.get(old)!);
      this.thumbUrls.delete(old);
      this.thumbs.delete(old);
    }
    this.thumbWait.get(key)?.(url);
    const slot = this.slots.get(Number(key));
    if (slot) this.showPreview(Number(key), slot);
  }

  /** A picture that is being shown again counts as just used. */
  private touch(key: string): string | undefined {
    const url = this.thumbUrls.get(key);
    if (url) { this.thumbUrls.delete(key); this.thumbUrls.set(key, url); }
    return url;
  }

  /** Says on the page's layer whether everything this view needs of it is drawn (the viewer's tests time it). */
  private mark(i: number): void {
    const slot = this.slots.get(i);
    const want = this.wanted.get(i);
    if (slot) slot.layer.dataset.sharp = want && [...want].every((k) => this.drawn.has(k)) ? '1' : '0';
  }

  private async buildText(i: number, slot: Slot): Promise<void> {
    const gen = ++slot.textGen;
    try {
      const [{ content }, page] = await Promise.all([this.textContent(i), this.page(i)]);
      if (gen !== slot.textGen || this.slots.get(i) !== slot) return;
      // Built out of the document and moved in whole. PDF.js measures every run as it adds it,
      // and in the document each measure makes the browser restyle the whole window: 43 s for the
      // 1,500 runs of one dense isometric, against 0.1 s this way.
      const box = document.createElement('div');
      const tl = new this.lib.TextLayer({ textContentSource: content, container: box, viewport: page.getViewport({ scale: 1, rotation: 0 }) });
      slot.textLayer = tl;
      await tl.render();
      if (gen !== slot.textGen || this.slots.get(i) !== slot) return;
      slot.text.style.setProperty('--min-font-size', box.style.getPropertyValue('--min-font-size'));
      slot.text.replaceChildren(...box.childNodes);
      // the text layer fills its page box; the box's size follows the zoom
      slot.text.style.width = '100%';
      slot.text.style.height = '100%';
    } catch { /* no text (a scan) or cancelled */ }
  }

  /** Draw what this view needs, drop what it does not. */
  update(view: DrawView): void {
    if (this.dead) return;
    // turned: what is kept of pages out of view was drawn the other way up
    if (this.last && this.last.rotation !== view.rotation) for (const d of [...this.drawn.values()]) if (!this.slots.has(d.page) || this.thumbUrls.has(String(d.page))) this.drop(d.key);
    this.last = view;
    this.clock++;
    const needed = new Set<string>();
    for (const [i, slot] of this.slots) this.showPreview(i, slot);
    // pages about to scroll in: drawn ahead, after everything in view, when one canvas holds them
    for (const i of view.near ?? []) {
      const slot = this.slots.get(i);
      const info = this.infos[i];
      if (!slot || !info || view.visible.has(i)) continue;
      const disp = rotatedSize(info.size, view.rotation);
      const rot = (info.rotate + view.rotation) % 360;
      const plan = planPage(disp.w * view.scale, disp.h * view.scale, view.dpr);
      const whole = plan.mode === 'single' ? 1 : plan.base;
      const id = `${i}|${plan.mode === 'single' ? 's' : 'b'}|${rot}@${(plan.devW / disp.w).toFixed(5)}`;
      // sheets that take long to draw are not drawn ahead: the work would hold up the sheet the reader goes to next
      if (this.cost > AHEAD_MAX_MS && !this.drawn.has(id)) continue;
      const key = this.need(id, i, 10, (job) => this.drawWhole(job, i, (plan.devW / disp.w) * whole, rot, slot, plan.mode !== 'single', view.rotation));
      // tiles already drawn stay while the page is just outside the view: scrolling back and forth draws nothing again
      const keys = new Set([key, ...(plan.mode === 'tiled' ? tilesAt(this.drawn.keys(), i, `${rot}@${(plan.devW / disp.w).toFixed(5)}`).filter((k) => !k.endsWith(BY_PDFJS)) : [])]);
      this.wanted.set(i, keys);
      for (const k of keys) needed.add(k);
    }
    for (const [i, frac] of view.visible) {
      const slot = this.slots.get(i);
      const info = this.infos[i];
      if (!slot) continue;
      if (!info) { void this.loadInfo(i).then(() => { if (this.last === view) this.update(view); }).catch(() => {}); continue; }
      const disp = rotatedSize(info.size, view.rotation);
      const rot = (info.rotate + view.rotation) % 360;
      const plan = planPage(disp.w * view.scale, disp.h * view.scale, view.dpr);
      const devScale = plan.devW / disp.w;
      const sig = `${rot}@${devScale.toFixed(5)}`;
      const keys = new Set<string>();
      const center = { x: frac.x + frac.w / 2, y: frac.y + frac.h / 2 };
      if (plan.mode === 'single') {
        keys.add(this.need(`${i}|s|${sig}`, i, 1, (job) => this.drawWhole(job, i, devScale, rot, slot, false, view.rotation)));
      } else {
        keys.add(this.need(`${i}|b|${sig}`, i, this.kept(String(i)) ? 4 : 0, (job) => this.drawWhole(job, i, devScale * plan.base, rot, slot, true, view.rotation)));
        const devRect = { x: frac.x * plan.devW, y: frac.y * plan.devH, w: frac.w * plan.devW, h: frac.h * plan.devH };
        for (const t of tilesFor(plan.devW, plan.devH, devRect)) {
          const d = Math.hypot((t.x + t.w / 2) / plan.devW - center.x, (t.y + t.h / 2) / plan.devH - center.y);
          keys.add(this.need(`${i}|t|${sig}|${t.col},${t.row}`, i, 2 + d, (job) => this.drawTile(job, i, devScale, rot, slot, t, plan.devW, plan.devH)));
        }
      }
      this.wanted.set(i, keys);
      for (const k of keys) needed.add(k);
    }
    // what PDF.js drew of a sheet PDFium is taking over is still what the reader sees of it
    for (const d of this.drawn.values()) { d.needed = needed.has(d.key) || (this.taking.has(d.page) && d.key.endsWith(BY_PDFJS)); if (d.needed) d.lastUsed = this.clock; }
    // what is queued or drawing but no longer in view
    for (const j of this.queue) if (!j.keep && !needed.has(j.key)) j.cancelled = true;
    this.queue = this.queue.filter((j) => !j.cancelled);
    for (const j of this.running.values()) if (!j.keep && !needed.has(j.key)) { j.cancelled = true; j.task?.cancel(); }
    for (const i of this.slots.keys()) { this.sweep(i); this.mark(i); }
    this.budget();
    // a thumbnail being drawn gives way to the view: one document's drawings run one after another, and a heavy page takes seconds
    if (this.queue.some((j) => !j.keep)) for (const j of this.running.values()) if (j.keep && !j.preempted) { j.preempted = true; j.task?.cancel(); }
    this.pump();
  }

  /**
   * Let go of what PDF.js keeps for a page that is neither near the view nor being drawn: its
   * decoded images and operator list. Without this every page ever drawn or read stays in memory
   * (gigabytes on a long file of scanned sheets).
   */
  private release(i: number): void {
    if (this.dead || this.slots.has(i)) return;
    for (const j of this.running.values()) if (j.page === i) return;
    this.boxRot.delete(i);
    void this.proxies.get(i)?.then((p) => { if (!this.slots.has(i)) p.cleanup(); }).catch(() => {});
  }

  private need(key: string, page: number, prio: number, run: (job: Job) => Promise<void>): string {
    const d = this.drawn.get(key);
    if (d) { d.lastUsed = this.clock; return key; }
    if (this.running.has(key)) return key;
    const q = this.queue.find((j) => j.key === key);
    if (q) q.prio = prio; else this.queue.push({ key, page, prio, run });
    return key;
  }

  private pump(): void {
    while (!this.dead && this.running.size < (this.raster ? RASTER_CONCURRENCY : CONCURRENCY) && this.queue.length) {
      const job = nextJob(this.queue, this.running.size, this.last ? [...this.last.visible.keys()] : []);
      if (!job) break;
      this.queue = this.queue.filter((j) => j !== job && !j.cancelled);
      this.running.set(job.key, job);
      void job.run(job).catch(() => { /* cancelled, or the page could not be drawn */ }).finally(() => {
        // not when PDFium took the drawing over meanwhile: the key is then another job's
        if (this.running.get(job.key) === job) this.running.delete(job.key);
        this.release(job.page);
        this.pump();
      });
    }
  }

  private place(job: Job, i: number, slot: Slot, canvas: HTMLCanvasElement, style: Partial<CSSStyleDeclaration>): void {
    if (job.cancelled || this.dead || this.slots.get(i) !== slot) { canvas.width = 0; canvas.height = 0; return; }
    Object.assign(canvas.style, { position: 'absolute', ...style, visibility: this.taking.has(i) ? 'hidden' : '' });
    canvas.setAttribute('aria-hidden', 'true');
    canvas.dataset.key = job.key;
    slot.layer.appendChild(canvas);
    this.drawn.set(job.key, { key: job.key, canvas, pixels: canvas.width * canvas.height, needed: true, lastUsed: this.clock, page: i, whole: !canvas.classList.contains('pdfv-tile') });
    this.sweep(i);
    this.mark(i);
    this.budget();
    this.onDrawn?.();
  }

  /** Quarter turns the reader added to the page's own way up (PDFium applies the page's own itself). */
  private turns(i: number, rot: number): number {
    return ((((rot - (this.infos[i]?.rotate ?? 0)) / 90) % 4) + 4) % 4;
  }

  /**
   * Draw into the canvas with PDFium. False when this file is drawn by PDF.js instead (PDFium
   * could not open it, or has just failed on this page): the caller then draws it.
   */
  private async pdfium(job: Job, canvas: HTMLCanvasElement, what: RasterJob): Promise<boolean> {
    if (this.pdfjsPages.has(what.page)) return false;
    // workers still starting are not waited for (on a loaded PC that is many seconds): PDF.js draws, and `adopt` hands over
    const raster = this.raster;
    if (!raster || raster.closed || this.dead) return false;
    if (job.cancelled) throw new Error('cancelled');
    const whole = what.x === 0 && what.y === 0 && what.w === what.W && what.h === what.H;
    // the pool hands its workers to the sheet in view first: a drawing it has started cannot be stopped
    what = { ...what, prio: job.keep ? 50 : job.prio };
    // a small whole page (a thumbnail, the stand-in under tiles) is drawn larger and scaled down in the worker
    const task = whole ? raster.draw(Math.max(what.W, what.H) <= OVERSAMPLE_PX ? { ...what, over: 2 } : what) : this.tileOf(raster, what);
    job.task = { cancel: () => task.cancel() } as unknown as RenderTask;
    if (job.preempted) task.cancel();
    let bitmap: ImageBitmap;
    try { bitmap = await task.promise; } catch (e) {
      if (job.cancelled || job.preempted || this.dead) throw e;
      // a page with a form field, a bare mark-up or a font the file does not carry: PDF.js draws that page
      if (e instanceof NeedsPdfjs) { this.pdfjsPages.add(what.page); console.info(`PDFT ${e.message}: drawn by PDF.js`); this.tell(); return false; }
      console.warn(`PDFT PDFium gave up on page ${what.page + 1}: ${(e as Error).message}`);
      // the pool is closed (a worker died or hung): PDF.js draws this file from here on
      if (raster.closed && this.raster === raster) this.raster = null;
      // one drawing failed (not enough memory for a large region, say): PDF.js draws this page, all of
      // it, so that one sheet is never part one engine's work and part the other's
      this.pdfjsPages.add(what.page);
      for (const d of [...this.drawn.values()]) if (d.page === what.page) this.drop(d.key);
      this.tell();
      queueMicrotask(() => { if (!this.dead && this.last) this.update(this.last); });
      return false;
    }
    if (job.cancelled || this.dead) { bitmap.close(); throw new Error('cancelled'); }
    const ctx = canvas.getContext('bitmaprenderer');
    if (ctx) ctx.transferFromImageBitmap(bitmap); else { canvas.getContext('2d')?.drawImage(bitmap, 0, 0); bitmap.close(); }
    return true;
  }

  /**
   * A tile, drawn with the other tiles of its page asked for in the same moment: PDFium walks
   * the whole page for every drawing, so eight tiles one by one cost eight walks and the eight
   * as one region cost one.
   */
  private tileOf(raster: Raster, what: RasterJob): RasterTask {
    const key = `${what.page}|${what.W}|${what.H}|${what.turns}`;
    let batch = this.tileBatches.get(key);
    if (!batch) {
      const made: TileBatch = [];
      batch = made;
      this.tileBatches.set(key, made);
      setTimeout(() => {
        this.tileBatches.delete(key);
        // one region a worker, side by side: a heavy sheet is walked once by each, a light one has half the pixels each
        const live = made.filter((t) => !t.cancelled).sort((p, q) => p.what.y - q.what.y || p.what.x - q.what.x);
        const groups = Math.max(1, Math.min(raster.size, live.length));
        const each = Math.ceil(live.length / groups);
        for (let g = 0; g < live.length; g += each) void this.drawTiles(raster, live.slice(g, g + each));
      }, 0);
    }
    let entry!: TileBatch[number];
    const promise = new Promise<ImageBitmap>((resolve, reject) => { entry = { what, resolve, reject, cancelled: false }; });
    batch.push(entry);
    return { promise, cancel: () => { if (!entry.cancelled) { entry.cancelled = true; entry.cancel?.(); entry.reject(new Error('cancelled')); } } };
  }

  private async drawTiles(raster: Raster, tiles: TileBatch): Promise<void> {
    if (!tiles.length) return;
    const { page, W, H, turns } = tiles[0].what;
    const x = Math.min(...tiles.map((t) => t.what.x)), y = Math.min(...tiles.map((t) => t.what.y));
    const w = Math.max(...tiles.map((t) => t.what.x + t.what.w)) - x, h = Math.max(...tiles.map((t) => t.what.y + t.what.h)) - y;
    // tiles far apart (two corners of a sheet) are not worth one huge picture
    if (tiles.length === 1 || w * h > TILE_REGION_MAX_PX) {
      for (const t of tiles) { const one = raster.draw(t.what); t.cancel = () => one.cancel(); one.promise.then(t.resolve, t.reject); }
      return;
    }
    const region = raster.draw({ page, W, H, turns, x, y, w, h, prio: Math.min(...tiles.map((t) => t.what.prio ?? 0)) });
    // the region is given up only when nobody wants any of it any more
    for (const t of tiles) t.cancel = () => { if (tiles.every((o) => o.cancelled)) region.cancel(); };
    try {
      const bitmap = await region.promise;
      await Promise.all(tiles.map(async (t) => {
        if (t.cancelled) return;
        try { t.resolve(await createImageBitmap(bitmap, t.what.x - x, t.what.y - y, t.what.w, t.what.h)); } catch (e) { t.reject(e as Error); }
      }));
      bitmap.close();
    } catch (e) { for (const t of tiles) if (!t.cancelled) t.reject(e as Error); }
  }

  private async drawWhole(job: Job, i: number, scale: number, rot: number, slot: Slot, base: boolean, rotation: number): Promise<void> {
    const page = await this.page(i);
    if (job.cancelled) return;
    const vp = page.getViewport({ scale, rotation: rot });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    if (base) canvas.className = 'pdfv-base';
    const alone = this.running.size <= 1;
    const t0 = performance.now();
    if (!(await this.pdfium(job, canvas, { page: i, W: canvas.width, H: canvas.height, x: 0, y: 0, w: canvas.width, h: canvas.height, turns: this.turns(i, rot) }))) {
      job.task = page.render({ canvas, viewport: vp, background: '#ffffff', recordOperations: this.boxing(i, page, rot) });
      await job.task.promise;
    }
    const took = performance.now() - t0;
    // timed only when it had the workers to itself: waiting behind other drawings is not the sheet's cost
    if (alone) this.cost = this.cost ? (this.cost + took) / 2 : took;
    this.keepPreview(i, rotation, canvas);
    this.place(job, i, slot, canvas, { left: '0', top: '0', width: '100%', height: '100%', zIndex: base ? '0' : '1' });
  }

  private async drawTile(job: Job, i: number, scale: number, rot: number, slot: Slot, t: { x: number; y: number; w: number; h: number }, devW: number, devH: number): Promise<void> {
    const page = await this.page(i);
    if (job.cancelled) return;
    const vp = page.getViewport({ scale, rotation: rot });
    const canvas = document.createElement('canvas');
    canvas.width = t.w;
    canvas.height = t.h;
    canvas.className = 'pdfv-tile';
    // only the operations that touch this tile are run, once a whole drawing of the page has boxed them
    const boxes = this.boxRot.get(i) === rot ? (page as unknown as { recordedBBoxes: { isEmpty(k: number): boolean; minX(k: number): number; minY(k: number): number; maxX(k: number): number; maxY(k: number): number } | null }).recordedBBoxes : null;
    const x0 = (t.x - 2) / devW, y0 = (t.y - 2) / devH, x1 = (t.x + t.w + 2) / devW, y1 = (t.y + t.h + 2) / devH;
    const operationsFilter = boxes ? (k: number) => !boxes.isEmpty(k) && boxes.minX(k) <= x1 && boxes.maxX(k) >= x0 && boxes.minY(k) <= y1 && boxes.maxY(k) >= y0 : undefined;
    if (!(await this.pdfium(job, canvas, { page: i, W: devW, H: devH, x: t.x, y: t.y, w: t.w, h: t.h, turns: this.turns(i, rot) }))) {
      job.task = page.render({ canvas, viewport: vp, transform: [1, 0, 0, 1, -t.x, -t.y], background: '#ffffff', operationsFilter });
      await job.task.promise;
    }
    const pct = (v: number, of: number) => `${(100 * v) / of}%`;
    // a hair of overlap hides seams between neighbouring tiles at fractional positions
    this.place(job, i, slot, canvas, { left: pct(t.x, devW), top: pct(t.y, devH), width: `calc(${pct(t.w, devW)} + 0.6px)`, height: `calc(${pct(t.h, devH)} + 0.6px)`, zIndex: '2' });
  }

  /** Whether this whole drawing should box the page's operations (once a page, at one rotation), for cheap tiles later. */
  private boxing(i: number, page: PDFPageProxy, rot: number): boolean {
    if ((page as unknown as { recordedBBoxes: unknown }).recordedBBoxes) return false;
    if (!this.boxRot.has(i)) this.boxRot.set(i, rot);
    return this.boxRot.get(i) === rot;
  }

  /** Once everything a page needs is drawn, remove what it showed before (another zoom or rotation). */
  private sweep(i: number): void {
    const want = this.wanted.get(i);
    if (!want) return;
    for (const k of want) if (!this.drawn.has(k)) return;
    for (const d of [...this.drawn.values()]) if (d.page === i && !want.has(d.key)) this.drop(d.key);
  }

  private budget(): void {
    for (const key of evict([...this.drawn.values()], PIXEL_BUDGET)) this.drop(key);
    for (const key of evict([...this.drawn.values()].filter((d) => !d.needed), KEPT_OUT_OF_VIEW)) this.drop(key);
  }

  private drop(key: string): void {
    const d = this.drawn.get(key);
    if (!d) return;
    this.drawn.delete(key);
    d.canvas.remove();
    // PDF.js's drawing of a sheet is gone (PDFium's are all there, or it had to go): what PDFium has drawn of it shows
    if (key.endsWith(BY_PDFJS) && this.taking.delete(d.page)) for (const o of this.drawn.values()) if (o.page === d.page) o.canvas.style.visibility = '';
    // give the memory back now, not when the canvas is collected
    d.canvas.width = 0;
    d.canvas.height = 0;
  }

  /** Device pixels drawn right now (the budget's measure). */
  get pixels(): number { let n = 0; for (const d of this.drawn.values()) n += d.pixels; return n; }
  get pending(): number { return this.queue.length + this.running.size; }

  // ---------------------------------------------------------------- text
  textContent(i: number): Promise<{ content: TextContent; text: PageText }> {
    let p = this.texts.get(i);
    if (!p) {
      p = this.page(i).then(async (page) => {
        const content = await page.getTextContent();
        const runs = content.items.filter((x) => typeof (x as { str?: unknown }).str === 'string') as unknown as TextRun[];
        return { content, text: pageText(runs) };
      });
      this.texts.set(i, p);
      p.catch(() => this.texts.delete(i));
    }
    return p;
  }

  async text(i: number): Promise<PageText> { return (await this.textContent(i)).text; }

  // ---------------------------------------------------------------- thumbnails
  /** A small picture of a page the page's own way up (an object URL): taken from the page's own drawing when there is one, drawn after everything in view when there is not. */
  thumbnail(i: number): Promise<string> {
    const key = String(i);
    this.held.set(i, (this.held.get(i) ?? 0) + 1);
    const have = this.kept(key) ? this.touch(key) : undefined;
    if (have) return Promise.resolve(have);
    let p = this.thumbs.get(key);
    if (p) return p;
    p = new Promise<string>((resolve, reject) => {
      this.thumbWait.set(key, (url) => { this.thumbWait.delete(key); resolve(url); });
      this.queue.push({
        key: `thumb:${key}`, page: i, prio: 50, keep: true,
        run: async (job) => {
          try {
            await this.capturing.get(key);
            if (this.kept(key)) return;
            if (!this.held.get(i)) throw new Error('No longer in the page strip');
            const page = await this.page(i);
            const info = await this.loadInfo(i);
            const vp = page.getViewport({ scale: PREVIEW_PX / Math.max(info.size.w, info.size.h), rotation: info.rotate });
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(vp.width));
            canvas.height = Math.max(1, Math.round(vp.height));
            if (!(await this.pdfium(job, canvas, { page: i, W: canvas.width, H: canvas.height, x: 0, y: 0, w: canvas.width, h: canvas.height, turns: 0 }))) {
              job.task = page.render({ canvas, viewport: vp, background: '#ffffff', recordOperations: this.boxing(i, page, info.rotate) });
              if (job.preempted) job.task.cancel();
              await job.task.promise;
            }
            const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
            canvas.width = 0;
            canvas.height = 0;
            if (!blob || this.dead) throw new Error('No thumbnail');
            if (!this.kept(key)) this.storePreview(key, URL.createObjectURL(blob));
          } catch (e) {
            // it gave way to the view: it goes again when the view is drawn
            if (job.preempted && !this.dead) { job.preempted = false; job.task = undefined; this.queue.push(job); return; }
            this.thumbs.delete(key); this.thumbWait.delete(key); reject(e);
          }
        },
      });
      this.pump();
    });
    this.thumbs.set(key, p);
    return p;
  }

  /** The page strip no longer shows this page's picture (it scrolled out of the strip). */
  releaseThumbnail(i: number): void {
    const n = (this.held.get(i) ?? 0) - 1;
    if (n > 0) this.held.set(i, n); else this.held.delete(i);
  }

  /**
   * Read every page's text, one page after another once the first drawing is done, so a search
   * answers at once and the viewer can say whether the file has text at all. `onPage` is told
   * how many pages have been read and how many of them hold text.
   */
  async scanText(onPage: (read: number, withText: number) => void, limit = 400): Promise<void> {
    let withText = 0;
    const n = Math.min(this.count, limit);
    for (let i = 0; i < n && !this.dead; i++) {
      // the view goes first: reading a page's text takes the same worker its drawing needs
      while (!this.dead && (this.queue.some((j) => !j.keep) || [...this.running.values()].some((j) => !j.keep))) await new Promise((r) => setTimeout(r, 60));
      try { if (/\S/.test((await this.text(i)).text)) withText++; } catch { /* a page that cannot be read has no text */ }
      this.release(i);
      if (i >= TEXTS_KEPT && !this.slots.has(i)) this.texts.delete(i);
      if (!this.dead) onPage(i + 1, withText);
    }
  }

  destroy(): void {
    this.raster?.destroy();
    if (this.dead) return;
    this.dead = true;
    for (const i of [...this.slots.keys()]) this.detach(i);
    for (const k of [...this.drawn.keys()]) this.drop(k);
    for (const j of this.running.values()) { j.cancelled = true; j.task?.cancel(); }
    this.queue = [];
    for (const [k, u] of this.thumbUrls) if (!this.lent.has(k)) URL.revokeObjectURL(u);
    this.thumbUrls.clear();
    void this.doc.loadingTask.destroy().catch(() => {});
  }
}
