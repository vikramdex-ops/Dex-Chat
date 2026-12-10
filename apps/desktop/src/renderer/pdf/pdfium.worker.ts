// PDFium (the PDF engine of Chromium; BSD-3-Clause, built to WebAssembly by @embedpdf/pdfium, MIT)
// draws pages here, off the window's thread. PDF.js takes several seconds over a sheet of dense
// linework (a piping GAD: 140,000 paths a sheet); PDFium takes about one. One worker holds one
// copy of the file; the viewer starts a small pool of them (see raster.ts).
import { init, type WrappedPdfiumModule } from '@embedpdf/pdfium';

export type RasterRequest =
  | { t: 'open'; wasm: string; data: ArrayBuffer }
  /** Draw the region (x, y, w, h) of page `page` laid out W by H device pixels after `turns` quarter turns clockwise. */
  | { t: 'draw'; id: number; page: number; W: number; H: number; x: number; y: number; w: number; h: number; turns: number; over?: number };
export type RasterReply =
  | { t: 'opened'; count: number }
  | { t: 'failed'; message: string }
  | { t: 'drawn'; id: number; bitmap: ImageBitmap }
  | { t: 'error'; id: number; message: string };

/** Pages kept loaded: loading a dense sheet costs as much as a third of drawing it. */
const PAGES_KEPT = 3;
const FPDF_ANNOT = 0x01;
const FPDF_REVERSE_BYTE_ORDER = 0x10; // RGBA, as a canvas wants it
const BGRA = 4;

let m: WrappedPdfiumModule | null = null;
let doc = 0;
const pages = new Map<number, number>();
/** The module's memory: looked up each time, because it moves when it grows. */
const heap = () => (m!.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8;
const post = (r: RasterReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(r, transfer);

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
      m = await init({ wasmBinary: await (await fetch(q.wasm)).arrayBuffer() });
      m.PDFiumExt_Init();
      const bytes = new Uint8Array(q.data);
      const ptr = m.pdfium.wasmExports.malloc(bytes.length);
      if (!ptr) throw new Error('Not enough memory for the file');
      heap().set(bytes, ptr);
      doc = m.FPDF_LoadMemDocument(ptr, bytes.length, '');
      // a protected or damaged file: the viewer draws it with PDF.js instead
      if (!doc) throw new Error(`PDFium could not open the file (${m.FPDF_GetLastError()})`);
      post({ t: 'opened', count: m.FPDF_GetPageCount(doc) });
    } catch (err) { post({ t: 'failed', message: err instanceof Error ? err.message : String(err) }); }
    return;
  }
  try {
    if (!m || !doc) throw new Error('No file is open');
    const page = pageOf(q.page);
    // PDFium never draws a line thinner than a pixel, so a small picture of dense linework comes
    // out black: it is drawn larger here and scaled down
    const k = Math.max(1, Math.min(3, Math.round(q.over ?? 1)));
    const w = q.w * k, h = q.h * k;
    const bmp = m.FPDFBitmap_CreateEx(w, h, BGRA, 0, 0);
    if (!bmp) throw new Error('Not enough memory for the drawing');
    let image: ImageData;
    try {
      m.FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
      m.FPDF_RenderPageBitmap(bmp, page, -q.x * k, -q.y * k, q.W * k, q.H * k, q.turns & 3, FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER);
      const at = m.FPDFBitmap_GetBuffer(bmp);
      const stride = m.FPDFBitmap_GetStride(bmp);
      const out = new Uint8ClampedArray(w * h * 4);
      if (stride === w * 4) out.set(heap().subarray(at, at + out.length));
      else for (let y = 0; y < h; y++) out.set(heap().subarray(at + y * stride, at + y * stride + w * 4), y * w * 4);
      image = new ImageData(out, w, h);
    } finally { m.FPDFBitmap_Destroy(bmp); }
    const bitmap = await createImageBitmap(image, k > 1 ? { resizeWidth: q.w, resizeHeight: q.h, resizeQuality: 'medium' } : undefined);
    post({ t: 'drawn', id: q.id, bitmap }, [bitmap]);
  } catch (err) { post({ t: 'error', id: q.id, message: err instanceof Error ? err.message : String(err) }); }
};
