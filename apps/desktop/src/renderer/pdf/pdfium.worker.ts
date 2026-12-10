// PDFium (the PDF engine of Chromium; BSD-3-Clause, built to WebAssembly by @embedpdf/pdfium, MIT)
// draws pages here, off the window's thread. PDF.js takes several seconds over a sheet of dense
// linework (a piping GAD: 140,000 paths a sheet); PDFium takes about one. One worker holds one
// copy of the file; the viewer starts a small pool of them (see raster.ts). What is done with a
// page (may PDFium draw it, and the drawing) is in pdfium-page.ts.
import { init, type WrappedPdfiumModule } from '@embedpdf/pdfium';
import { drawRegion, unfit } from './pdfium-page.ts';

export type RasterRequest =
  | { t: 'open'; data: Blob }
  /** Draw the region (x, y, w, h) of page `page` laid out W by H device pixels after `turns` quarter turns clockwise. */
  | { t: 'draw'; id: number; page: number; W: number; H: number; x: number; y: number; w: number; h: number; turns: number; over?: number };
export type RasterReply =
  | { t: 'opened'; count: number }
  | { t: 'failed'; message: string }
  | { t: 'drawn'; id: number; bitmap: ImageBitmap }
  /** `pdfjs`: this page is one PDFium would draw wrongly (see `unfit`); PDF.js draws it. */
  | { t: 'error'; id: number; message: string; pdfjs?: boolean };

/** Pages kept loaded: loading a dense sheet costs as much as a third of drawing it. */
const PAGES_KEPT = 3;

let m: WrappedPdfiumModule | null = null;
let doc = 0;
const pages = new Map<number, number>();
/** The module's memory: looked up each time, because it moves when it grows. */
const heap = () => (m!.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8;
const post = (r: RasterReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(r, transfer);
/** Why each page looked at so far is not PDFium's to draw ('' when it is): a page is looked at once. */
const checked = new Map<number, string>();

function pageOf(i: number): number {
  let p = pages.get(i);
  if (p) { pages.delete(i); pages.set(i, p); return p; }
  p = m!.FPDF_LoadPage(doc, i);
  if (!p) throw new Error(`Page ${i + 1} could not be loaded`);
  pages.set(i, p);
  if (pages.size > PAGES_KEPT) {
    const [old, handle] = pages.entries().next().value!;
    pages.delete(old);
    m!.FPDF_ClosePage(handle);
  }
  return p;
}

self.onmessage = async (e: MessageEvent<RasterRequest>) => {
  const q = e.data;
  if (q.t === 'open') {
    try {
      // the WebAssembly file is the package's own, placed beside this worker by the bundler: one copy in the app
      m = await init({});
      m.PDFiumExt_Init();
      // the file goes into PDFium's memory in pieces: this worker holds one copy of it, not two
      const size = q.data.size;
      const ptr = m.pdfium.wasmExports.malloc(size);
      if (!ptr) throw new Error('Not enough memory for the file');
      const PIECE = 8 << 20;
      for (let at = 0; at < size; at += PIECE) heap().set(new Uint8Array(await q.data.slice(at, at + PIECE).arrayBuffer()), ptr + at);
      doc = m.FPDF_LoadMemDocument(ptr, size, '');
      // a protected or damaged file: the viewer draws it with PDF.js instead
      if (!doc) throw new Error(`PDFium could not open the file (${m.FPDF_GetLastError()})`);
      post({ t: 'opened', count: m.FPDF_GetPageCount(doc) });
    } catch (err) { post({ t: 'failed', message: err instanceof Error ? err.message : String(err) }); }
    return;
  }
  try {
    if (!m || !doc) throw new Error('No file is open');
    const page = pageOf(q.page);
    let why = checked.get(q.page);
    if (why === undefined) { why = unfit(m, page); checked.set(q.page, why); }
    if (why) { post({ t: 'error', id: q.id, message: `Page ${q.page + 1} has ${why}`, pdfjs: true }); return; }
    const { data, w, h, k } = drawRegion(m, page, q);
    const bitmap = await createImageBitmap(new ImageData(data, w, h), k > 1 ? { resizeWidth: q.w, resizeHeight: q.h, resizeQuality: 'medium' } : undefined);
    post({ t: 'drawn', id: q.id, bitmap }, [bitmap]);
  } catch (err) { post({ t: 'error', id: q.id, message: err instanceof Error ? err.message : String(err) }); }
};
