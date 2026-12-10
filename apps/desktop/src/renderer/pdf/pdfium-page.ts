// What the PDFium worker does with one page, apart from the worker's own messages: decide whether
// PDFium may draw it, and draw a region of it into plain RGBA bytes. Kept free of anything a
// worker or a window has, so the tests run it as it is (see test/pdf-pdfium.test.ts).
import type { WrappedPdfiumModule } from '@embedpdf/pdfium';

/** The module's memory: looked up each time, because it moves when it grows. */
const heap = (m: WrappedPdfiumModule) => (m.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8;

/** Fonts PDFium brings its own stand-ins for when a file does not embed them. */
const STANDARD_FONT = /arial|helvetica|times|courier|symbol|zapf|dingbat/i;
const TEXT_OBJECT = 1, FORM_OBJECT = 5;
const LINK = 2, POPUP = 16, WIDGET = 20;
const FPDF_ANNOT = 0x01;
const FPDF_REVERSE_BYTE_ORDER = 0x10; // RGBA, as a canvas wants it
const BGRA = 4;

/** Objects of one page (those inside its form objects counted too) looked at for their fonts. Past this the page is not vouched for. */
export const FONT_CHECK_MAX = 1_000_000;
/** Form objects inside form objects are followed this deep. */
export const FORM_DEPTH_MAX = 12;

/**
 * Why PDFium should not draw this page, or '' when it may. PDFium here has no form filler and no
 * fonts of the PC: a form field or a mark-up without its own picture would be left out, and text
 * in a font the file does not embed (other than the standard ones) would come out in the wrong
 * glyphs or none. PDF.js draws those pages. Text is looked for in the page and in the form
 * objects it uses, however nested; a page with more objects than `limit`, or nested deeper than
 * FORM_DEPTH_MAX, could hide such text where it was not looked at, so PDF.js draws that too.
 * The pictures of mark-ups themselves are not looked into for fonts.
 */
export function unfit(m: WrappedPdfiumModule, page: number, limit = FONT_CHECK_MAX): string {
  const annots = m.FPDFPage_GetAnnotCount(page);
  for (let k = 0; k < annots; k++) {
    const a = m.FPDFPage_GetAnnot(page, k);
    if (!a) continue;
    const kind = m.FPDFAnnot_GetSubtype(a);
    let why = '';
    if (kind === WIDGET) why = 'a form field';
    // GetAP with no buffer gives the bytes its picture needs: 2 (an empty string) when it has none
    else if (kind !== LINK && kind !== POPUP && m.FPDFAnnot_GetAP(a, 0, 0, 0) <= 2) why = 'a mark-up without its own picture';
    m.FPDFPage_CloseAnnot(a);
    if (why) return why;
  }
  const seen = new Set<number>();
  const buf = m.pdfium.wasmExports.malloc(256);
  let looked = 0;
  const UNCHECKED = 'more drawing objects than are checked for fonts';
  const fonts = (count: number, at: (k: number) => number, depth: number): string => {
    for (let k = 0; k < count; k++) {
      if (++looked > limit) return UNCHECKED;
      const o = at(k);
      if (!o) continue;
      const type = m.FPDFPageObj_GetType(o);
      if (type === FORM_OBJECT) {
        if (depth >= FORM_DEPTH_MAX) return UNCHECKED;
        const inside = fonts(m.FPDFFormObj_CountObjects(o), (j) => m.FPDFFormObj_GetObject(o, j), depth + 1);
        if (inside) return inside;
        continue;
      }
      if (type !== TEXT_OBJECT) continue;
      const font = m.FPDFTextObj_GetFont(o);
      if (!font || seen.has(font)) continue;
      seen.add(font);
      if (m.FPDFFont_GetIsEmbedded(font) === 1) continue;
      const len = Math.min(255, m.FPDFFont_GetBaseFontName(font, buf, 256));
      const name = new TextDecoder().decode(heap(m).subarray(buf, buf + Math.max(0, len - 1)));
      if (!STANDARD_FONT.test(name)) return `a font that is not in the file (${name || 'unnamed'})`;
    }
    return '';
  };
  try { return fonts(m.FPDFPage_CountObjects(page), (k) => m.FPDFPage_GetObject(page, k), 0); } finally { m.pdfium.wasmExports.free(buf); }
}

export interface Region { W: number; H: number; x: number; y: number; w: number; h: number; turns: number; over?: number }

/**
 * Draw the region (x, y, w, h) of a page laid out W by H device pixels after `turns` quarter turns
 * clockwise, mark-ups included, on white. The bytes are RGBA, `k` times the region each way:
 * PDFium never draws a line thinner than a pixel, so a small picture of dense linework comes out
 * black; it is drawn larger here and scaled down by the caller.
 */
export function drawRegion(m: WrappedPdfiumModule, page: number, q: Region): { data: Uint8ClampedArray<ArrayBuffer>; w: number; h: number; k: number } {
  const k = Math.max(1, Math.min(3, Math.round(q.over ?? 1)));
  const w = q.w * k, h = q.h * k;
  const bmp = m.FPDFBitmap_CreateEx(w, h, BGRA, 0, 0);
  if (!bmp) throw new Error('Not enough memory for the drawing');
  try {
    m.FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff);
    m.FPDF_RenderPageBitmap(bmp, page, -q.x * k, -q.y * k, q.W * k, q.H * k, q.turns & 3, FPDF_ANNOT | FPDF_REVERSE_BYTE_ORDER);
    const at = m.FPDFBitmap_GetBuffer(bmp);
    const stride = m.FPDFBitmap_GetStride(bmp);
    const data = new Uint8ClampedArray(w * h * 4);
    if (stride === w * 4) data.set(heap(m).subarray(at, at + data.length));
    else for (let y = 0; y < h; y++) data.set(heap(m).subarray(at + y * stride, at + y * stride + w * 4), y * w * 4);
    return { data, w, h, k };
  } finally { m.FPDFBitmap_Destroy(bmp); }
}
