// Which pages PDFium may draw and which go to PDF.js, on a file of made-up mark-ups and form
// objects, run through the real PDFium (the same WebAssembly the app ships) and the worker's own
// page code. Mark-ups that carry their own picture are drawn; a form field, a mark-up without a
// picture and text in a font the file does not carry (also when it sits inside a form object)
// are PDF.js's. No comparison with PDF.js's pixels here: PDF.js needs a canvas, which these
// tests have not got.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { init, type WrappedPdfiumModule } from '@embedpdf/pdfium';
import { FONT_CHECK_MAX, FORM_DEPTH_MAX, drawRegion, unfit } from '../src/renderer/pdf/pdfium-page.ts';
import { A4, MARKED_PAGES, MARKS, a4Document, markedUpPdf } from './pdf-fixtures.ts';

let m: WrappedPdfiumModule;
const open = (bytes: Uint8Array): number => {
  const ptr = m.pdfium.wasmExports.malloc(bytes.length);
  (m.pdfium as unknown as { HEAPU8: Uint8Array }).HEAPU8.set(bytes, ptr);
  const doc = m.FPDF_LoadMemDocument(ptr, bytes.length, '');
  assert.ok(doc, 'PDFium opens the file');
  return doc;
};
let doc = 0;
const page = (i: number) => { const p = m.FPDF_LoadPage(doc, i); assert.ok(p, `page ${i + 1} loads`); return p; };

before(async () => {
  const wasm = fs.readFileSync(createRequire(import.meta.url).resolve('@embedpdf/pdfium/pdfium.wasm'));
  m = await init({ wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer });
  m.PDFiumExt_Init();
  doc = open(markedUpPdf());
});

/** Pixels that are not white inside a box given in points from the bottom left, on a page drawn one pixel a point. */
function inked(data: Uint8ClampedArray, [x0, y0, x1, y1]: number[]): number {
  let n = 0;
  for (let y = A4.h - y1; y < A4.h - y0; y++) for (let x = x0; x < x1; x++) { const at = (y * A4.w + x) * 4; if (data[at] < 250 || data[at + 1] < 250 || data[at + 2] < 250) n++; }
  return n;
}
const whole = { W: A4.w, H: A4.h, x: 0, y: 0, w: A4.w, h: A4.h, turns: 0 };

test('each page of the marked-up file goes to the engine that draws it right', () => {
  assert.equal(m.FPDF_GetPageCount(doc), MARKED_PAGES.length);
  const why = MARKED_PAGES.map((_, i) => unfit(m, page(i)));
  assert.deepEqual(why.map((w) => w === ''), MARKED_PAGES.map((p) => p.pdfium), why.map((w, i) => `${i + 1}: ${w || 'PDFium'}`).join('; '));
  assert.match(why[1], /mark-up without its own picture/);
  assert.match(why[2], /form field/);
  assert.match(why[4], /font that is not in the file \(Quillmark-Sans\)/, 'text inside a form object is looked at');
  assert.match(why[7], /more drawing objects than are checked/, 'nesting deeper than is followed is not vouched for');
});

test('mark-ups that carry their own picture are drawn where they sit', () => {
  const { data, w, h } = drawRegion(m, page(0), whole);
  assert.equal(w, A4.w); assert.equal(h, A4.h);
  for (const name of ['highlight', 'polygon', 'stamp', 'freeText'] as const) assert.ok(inked(data, MARKS[name]) > 40, `${name} is drawn (${inked(data, MARKS[name])} pixels)`);
  // the highlight fills its box in yellow
  const box = MARKS.highlight;
  assert.ok(inked(data, box) > 0.9 * (box[2] - box[0]) * (box[3] - box[1]), 'the highlight covers its box');
  const mid = ((A4.h - 648) * A4.w + 172) * 4;
  assert.ok(data[mid] > 200 && data[mid + 1] > 200 && data[mid + 2] < 80, `yellow, got ${[...data.subarray(mid, mid + 3)]}`);
  assert.equal(inked(data, MARKS.blank), 0, 'nothing is drawn where the page is empty');
  // the note with a picture, on its own page
  assert.ok(inked(drawRegion(m, page(6), whole).data, MARKS.note) > 300);
});

test('a region and a scaled-up drawing are the same page', () => {
  const [x0, y0, x1, y1] = MARKS.stamp;
  const part = drawRegion(m, page(0), { ...whole, x: x0, y: A4.h - y1, w: x1 - x0, h: y1 - y0 });
  assert.equal(part.data.length, (x1 - x0) * (y1 - y0) * 4);
  assert.ok(part.data.some((v) => v < 200), 'the stamp is in its region');
  const big = drawRegion(m, page(0), { ...whole, over: 2 });
  assert.deepEqual([big.w, big.h, big.k], [A4.w * 2, A4.h * 2, 2]);
});

test('a page with more objects than are looked at is given to PDF.js, not taken for fine', () => {
  const plain = open(a4Document(1));
  const p = m.FPDF_LoadPage(plain, 0);
  const n = m.FPDFPage_CountObjects(p);
  assert.ok(n > 10 && n < FONT_CHECK_MAX);
  assert.equal(unfit(m, p), '');
  assert.equal(unfit(m, p, n), '', 'exactly at the limit every object was looked at');
  assert.match(unfit(m, p, n - 1), /more drawing objects than are checked/);
  assert.ok(FORM_DEPTH_MAX >= 8, 'ordinary nesting (a block in a block in a title block) is followed');
});
