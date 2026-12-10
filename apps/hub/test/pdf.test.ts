import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { PdfError, readPdf, titleBlock } from '../src/pdf.ts';
import { at, atCid, buildPdf, drawingSheet } from './pdfs.ts';

const sheet = drawingSheet({ title: ['GENERAL ARRANGEMENT', 'PUMP HOUSE P-12'], rev: 'C', number: 'DDS-JR-GA-101' });

test('a title block drawn in a plain content stream', () => {
  const r = readPdf(buildPdf({ pages: [{ content: sheet }] }), 'GA-101.pdf');
  assert.equal(r.title, 'GENERAL ARRANGEMENT PUMP HOUSE P-12');
  assert.equal(r.revision, 'C');
  assert.equal(r.number, 'DDS-JR-GA-101');
  assert.equal(r.pages, 1);
  assert.ok(r.lines.includes('Jamnagar Refinery Expansion'));
});

test('Flate-compressed pages, objects packed in an object stream, and the information dictionary', () => {
  const r = readPdf(buildPdf({ pages: [{ content: at(40, 500, 'Notes only') }, { content: sheet, compress: true }], info: { Title: 'Pump house layout', Revision: 'D' }, objectStream: true }));
  assert.equal(r.pages, 2);
  assert.equal(r.infoTitle, 'Pump house layout');
  // the title block outranks the metadata
  assert.equal(r.title, 'GENERAL ARRANGEMENT PUMP HOUSE P-12');
  assert.equal(r.revision, 'C');
});

test('a title block inside a Form XObject', () => {
  const r = readPdf(buildPdf({ pages: [{ content: 'q 1 0 0 1 0 0 cm /TB Do Q', form: sheet, compress: true }] }));
  assert.equal(r.title, 'GENERAL ARRANGEMENT PUMP HOUSE P-12');
  assert.equal(r.number, 'DDS-JR-GA-101');
});

test('labels and values on one line: "Drawing title:", "Rev. B2", "Revision: 3", "REV. A"', () => {
  const cid = readPdf(buildPdf({ pages: [{ content: [atCid(50, 500, 'Drawing title: Pipe rack section'), atCid(50, 480, 'Rev. B2')].join('\n') }], cidFont: true }));
  assert.equal(cid.title, 'Pipe rack section');
  assert.equal(cid.revision, 'B2');
  const inline = readPdf(buildPdf({ pages: [{ content: [at(50, 500, 'TITLE: CABLE TRAY ROUTING'), at(50, 480, 'Revision: 3'), at(50, 460, 'Dwg No: E-204')].join('\n') }] }));
  assert.deepEqual([inline.title, inline.revision, inline.number], ['CABLE TRAY ROUTING', '3', 'E-204']);
  const cells = readPdf(buildPdf({ pages: [{ content: [at(50, 500, 'SHEET TITLE'), at(300, 500, 'FOUNDATION PLAN'), at(500, 500, 'REV. A')].join('\n') }] }));
  assert.equal(cells.title, 'FOUNDATION PLAN');
  assert.equal(cells.revision, 'A');
});

test('a revision schedule gives the latest revision; notes that mention revisions are ignored', () => {
  const content = drawingSheet({ title: ['PLOT PLAN'], rev: '', number: 'X-1', revTable: [['A', 'ISSUED FOR REVIEW', '2024-01-10'], ['B', 'ISSUED FOR CONSTRUCTION', '2024-03-02']] });
  const r = readPdf(buildPdf({ pages: [{ content }] }));
  assert.equal(r.title, 'PLOT PLAN');
  assert.equal(r.revision, 'B');
});

test('the metadata and the file name are never the title, revision or number', () => {
  const utf = readPdf(buildPdf({ pages: [{ content: at(50, 500, 'Hello') }], info: { Title: 'Site report — März', Revision: 'D' }, utf16Info: true }), 'GA-101_RevD.pdf');
  assert.equal(utf.infoTitle, 'Site report — März');
  assert.deepEqual([utf.title, utf.revision, utf.number], [null, null, null]);
  // a CAD export names the file it was plotted from: MM5162-868-PA.sha is not a drawing title
  const sha = readPdf(buildPdf({ pages: [{ content: sheet }], info: { Title: 'MM5162-868-PA.sha' } }));
  assert.equal(sha.title, 'GENERAL ARRANGEMENT PUMP HOUSE P-12');
  const bare = readPdf(buildPdf({ pages: [{ content: at(50, 500, 'LINE ID   SHEET   REV') + ' ' + at(50, 480, 'O 6) NOTES RUN ON') }], info: { Title: 'MM5162-868-PA.sha' } }));
  assert.deepEqual([bare.title, bare.revision, bare.number, bare.textLayer], [null, null, null, true]);
});

test('a scanned PDF has no text layer; labels drawn twice read once', () => {
  const scan = readPdf(buildPdf({ pages: [{ content: 'q 500 0 0 700 0 0 cm /Im0 Do Q' }], info: { Title: 'scan0001' } }));
  assert.deepEqual([scan.textLayer, scan.title, scan.revision, scan.number, scan.pages], [false, null, null, null, 1]);
  const twice = readPdf(buildPdf({ pages: [{ content: at(50, 500, 'DRAWING TITLE:DRAWING TITLE: PIPE RACK') }] }));
  assert.equal(twice.title, 'PIPE RACK');
});

test('words that only look like labels do not count', () => {
  const t = titleBlock(['Reviewed by: Priya', 'REVISION HISTORY', 'Project title: Jamnagar', 'Revisions are listed below']);
  assert.deepEqual(t, { title: null, revision: null, number: null });
});

test('files that are not PDFs, encrypted PDFs and broken PDFs are refused without crashing', () => {
  assert.throws(() => readPdf(Buffer.from('PK\u0003\u0004 a zip file')), PdfError);
  assert.throws(() => readPdf(buildPdf({ pages: [{ content: sheet }], encrypt: true })), /encrypted/);
  const good = buildPdf({ pages: [{ content: sheet, compress: true }], objectStream: true });
  for (const cut of [20, 200, Math.floor(good.length / 2), good.length - 30]) {
    const r = readPdf(good.subarray(0, cut));
    assert.equal(typeof r.pages, 'number');
  }
  // a stream that inflates to far more than it says is cut off, not read whole
  const bomb = zlib.deflateSync(Buffer.alloc(40 * 1024 * 1024, 0x20));
  const pdf = Buffer.concat([Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length ${bomb.length} /Filter /FlateDecode >>\nstream\n`), bomb, Buffer.from('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')]);
  const r = readPdf(pdf);
  assert.equal(r.pages, 1);
  assert.deepEqual(r.lines, []);
  // deep nesting and self-referencing objects
  const deep = Buffer.from(`%PDF-1.4\n1 0 obj\n${'['.repeat(5000)}\nendobj\n2 0 obj\n<< /Length 2 0 R >>\nstream\nabc\nendstream\nendobj\ntrailer << /Root 1 0 R /Info 2 0 R >>\n`);
  assert.doesNotThrow(() => readPdf(deep));
});
