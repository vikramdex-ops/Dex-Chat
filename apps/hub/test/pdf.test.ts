import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { PdfError, readPdf, titleBlock, type Fragment } from '../src/pdf.ts';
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
  assert.deepEqual(t, { title: null, revision: null, number: null, line: null });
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

// ------------------------------------------------------------------ title blocks read by position
// Each test draws the same facts in a different layout: nothing in the reader knows a template.
const cell = (x: number, y: number, text: string, size = 9, dir: [number, number] = [1, 0]): Fragment => ({ x, y, size, text, seq: 0, dx: dir[0], dy: dir[1] });
const read = (cells: Fragment[]) => { const { line, ...rest } = titleBlock([], [cells]); return line === null ? rest : { ...rest, line }; };

test('by position: a row of headings with each value in the cell under it, whatever its alignment', () => {
  // the ADNOC isometric sheet: "LINE ID" over the number, "REV" over the revision, values centred
  const sheet = [
    cell(1137, 129, 'CONTRACTOR PROJ NO:', 8.8), cell(1235, 129, '4422', 8.8), cell(1289, 129, 'UNIT', 8.8), cell(1353, 130, 'CWA', 8.8),
    cell(1449, 130, 'LINE ID', 8.8), cell(1556, 129, 'SHEET', 8.8), cell(1619, 130, 'REV', 8.8),
    cell(1137, 114, "DOCUMENT CLASS' NO:", 8.8), cell(1289, 113, '62', 9.9), cell(1433, 113, 'MM5162-868-OD', 9.9), cell(1553, 113, '1', 9.9), cell(1565, 115, 'OF', 8), cell(1580, 113, '3', 9.9), cell(1626, 114, 'E1', 9.9),
    cell(1136, 82, 'COMPANY ISO DWG NO:', 8.8), cell(1137, 32, 'LINE NUMBER:', 8.8), cell(1235, 32, 'MM5162-868-OD-2"-11312003-N', 8.8),
  ];
  // the sheet labels a line, not a drawing number ("COMPANY ISO DWG NO:" is blank): it is reported as the line
  const found = { title: null, revision: 'E1', number: null, line: 'MM5162-868-OD-2"-11312003-N' };
  assert.deepEqual(read(sheet), found);
  assert.deepEqual(read(sheet.filter((f) => !/^LINE NUMBER|11312003/.test(f.text))), { ...found, line: 'MM5162-868-OD' }, 'the cell under LINE ID');
  // the same sheet at three times the size
  assert.deepEqual(read(sheet.map((f) => ({ ...f, x: f.x * 3, y: f.y * 3, size: f.size * 3 }))), found);
  assert.deepEqual(read([cell(100, 50, 'DWG NO', 8), cell(300, 50, 'SHEET', 8), cell(400, 50, 'REV', 8), cell(100, 36, 'P12513-12-01-15-2110', 8), cell(300, 36, '1 OF 2', 8), cell(400, 36, 'B', 8)]),
    { title: null, revision: 'B', number: 'P12513-12-01-15-2110' });
  // a blank cell stays blank: the value of the heading beside it is not borrowed
  assert.deepEqual(read([cell(100, 50, 'DWG NO:', 8), cell(200, 60, 'UNIT', 8), cell(200, 50, '62', 8)]), { title: null, revision: null, number: null });
});

test('by position: a heading with its value to the right, and a title over several lines', () => {
  assert.deepEqual(read([cell(40, 90, 'DRAWING TITLE', 7), cell(40, 78, 'GENERAL ARRANGEMENT', 10), cell(40, 66, 'PUMP HOUSE P-12', 10), cell(40, 50, 'DRAWING NO.', 7), cell(120, 50, 'DDS-GA-101', 10), cell(240, 50, 'REV.', 7), cell(270, 50, 'C', 10)]),
    { title: 'GENERAL ARRANGEMENT PUMP HOUSE P-12', revision: 'C', number: 'DDS-GA-101' });
});

test('by position: a sheet drawn turned a quarter, and text at an angle, read upright', () => {
  const upright = [cell(100, 50, 'DRG. NO.', 8), cell(300, 50, 'REV', 8), cell(100, 36, 'DDS-PID-0042', 8), cell(300, 36, '3', 8)];
  for (const [dx, dy] of [[0, 1], [0, -1], [-1, 0], [Math.SQRT1_2, Math.SQRT1_2]] as Array<[number, number]>) {
    const turned = upright.map((f) => cell(f.x * dx - f.y * dy, f.x * dy + f.y * dx, f.text, f.size, [dx, dy]));
    assert.deepEqual(read(turned), { title: null, revision: '3', number: 'DDS-PID-0042' }, `turned to ${dx},${dy}`);
  }
  // notes running up the border do not disturb the title block
  assert.deepEqual(read([...upright, cell(20, 30, 'REV', 8, [0, 1]), cell(20, 80, 'DO NOT SCALE', 8, [0, 1])]), { title: null, revision: '3', number: 'DDS-PID-0042' });
});

test('by position: a revision schedule gives its latest row, growing down or up; a row that cannot be read gives none', () => {
  const head = (y: number) => [cell(100, y, 'REV', 8), cell(140, y, 'DATE', 8), cell(220, y, 'DESCRIPTION', 8)];
  const line = (y: number, rev: string) => [cell(102, y, rev, 8), cell(140, y, '12-03-26', 8), cell(220, y, 'ISSUED FOR REVIEW', 8)];
  assert.equal(read([...head(100), ...line(88, 'A'), ...line(76, 'B'), ...line(64, 'C')]).revision, 'C');
  assert.equal(read([...line(124, 'E1'), ...line(112, 'D2'), ...head(100)]).revision, 'E1');
  // a tick mark or a smudge in the column: the latest may lie beyond it, so none is given
  assert.equal(read([...head(100), ...line(88, 'A'), ...line(76, '??'), ...line(64, 'C')]).revision, null);
  // initials are not a revision
  assert.equal(read([cell(100, 50, 'REV', 8), cell(160, 50, 'CHECKED', 8), cell(100, 38, 'PK', 8), cell(160, 38, 'VS', 8)]).revision, null);
});

test('by position: what is not a title block is left alone', () => {
  // a list of reference documents under "Document No." and "Title"
  assert.deepEqual(read([cell(60, 300, 'Document No.', 9), cell(200, 300, 'Title', 9),
    cell(60, 286, 'PCP-001', 9), cell(200, 286, 'Project Control Procedures', 9), cell(60, 272, 'PCP-002', 9), cell(200, 272, 'Engineering Procedure', 9)]), { title: null, revision: null, number: null });
  // a page count where the number should be, and a label where the value should be
  assert.deepEqual(read([cell(60, 50, 'DOCUMENT NO.', 9), cell(160, 50, 'PAGE 1 OF 16', 9)]), { title: null, revision: null, number: null });
  assert.deepEqual(read([cell(60, 50, 'Document Title', 9), cell(160, 50, 'Supersedes N.:', 9)]), { title: null, revision: null, number: null });
  // two headings of equal standing that disagree: neither is taken
  assert.equal(read([cell(60, 50, 'REV:', 9), cell(90, 50, 'B', 9), cell(300, 50, 'REV:', 9), cell(330, 50, 'C', 9)]).revision, null);
  // a pipe's line is never the drawing number: each is reported under its own label, or not at all
  assert.deepEqual(read([cell(60, 50, 'LINE NUMBER:', 9), cell(140, 50, '6"-P-1001-A1A', 9)]), { title: null, revision: null, number: null, line: '6"-P-1001-A1A' });
  assert.deepEqual(read([cell(60, 50, 'LINE NUMBER:', 9), cell(140, 50, '6"-P-1001-A1A', 9), cell(60, 30, 'DWG NO:', 9), cell(140, 30, 'ISO-1001', 9)]), { title: null, revision: null, number: 'ISO-1001', line: '6"-P-1001-A1A' });
  // a title's second line is taken only when it is set like the first; anything else under it is not part of the title
  const title = [cell(40, 90, 'DRAWING TITLE', 7), cell(40, 78, 'GENERAL ARRANGEMENT', 10)];
  assert.equal(read([...title, cell(40, 66, 'PUMP HOUSE P-12', 10)]).title, 'GENERAL ARRANGEMENT PUMP HOUSE P-12');
  assert.equal(read([...title, cell(40, 66, 'ADNOC ONSHORE', 6)]).title, 'GENERAL ARRANGEMENT', 'smaller text under the title is something else');
  assert.equal(read([...title, cell(75, 66, 'FOR CONSTRUCTION', 10)]).title, 'GENERAL ARRANGEMENT', 'text that does not line up with the title is something else');
});

test('by position, from a real page: cells set apart in one text operator, on a turned page', () => {
  // the whole title block row written with one TJ, the cells set apart by wide jumps, on a page turned a quarter
  const row = (y: number, parts: string[]) => `BT /F1 9 Tf 0 1 -1 0 ${600 - y} 100 Tm [${parts.map((p, i) => `${i ? '-9000 ' : ''}(${p})`).join(' ')}] TJ ET`;
  const pdf = buildPdf({ pages: [{ content: [row(60, ['DWG NO', 'REV']), row(46, ['DDS-ISO-77', 'B'])].join('\n') }] });
  const got = readPdf(pdf);
  assert.deepEqual([got.number, got.textLayer], ['DDS-ISO-77', true]);
});
