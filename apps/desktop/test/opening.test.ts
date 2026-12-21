// Opening a received file: real files in a temporary folder, with Electron's shell stubbed so that
// nothing is ever started. Covers every place in the main process that opens one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import ts from 'typescript';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-opening-'));
const downloads = path.join(root, 'Downloads');
fs.mkdirSync(downloads);
const calls: Array<['open' | 'folder', string]> = [];
(globalThis as Record<string, unknown>).__electronStub = {
  app: { getPath: (k: string) => (k === 'downloads' ? downloads : path.join(root, k)) },
  protocol: {},
  shell: {
    openPath: async (p: string) => { calls.push(['open', p]); return p.endsWith('.nothing') ? 'No application' : ''; },
    showItemInFolder: (p: string) => { calls.push(['folder', p]); },
  },
};
registerHooks({
  resolve: (spec, ctx, next) => (spec === 'electron' ? { url: 'stub:electron', shortCircuit: true } : next(spec, ctx)),
  load: (url, ctx, next) => (url === 'stub:electron'
    ? { format: 'module', shortCircuit: true, source: 'export const { app, protocol, shell } = globalThis.__electronStub; export const session = {};' } : next(url, ctx)),
});
const { cachedFile, openFile, saveFile, saveSupportFile } = await import('../src/main/files.ts');
const { openTempCopy, saveBytes } = await import('../src/main/viewer.ts');
const { Drives } = await import('../src/main/drives.ts');
const { appLog } = await import('../src/main/applog.ts');
const { markReceived, openReceived, receivedName } = await import('../src/main/opening.ts');

const access = { host: '127.0.0.1', port: 1, fp: '', token: '' };
const bytes = new TextEncoder().encode('not a real program').buffer as ArrayBuffer;
let n = 0;
/** A hub file that this PC has already downloaded (nothing is asked of a hub). */
function received(name: string): string {
  const id = `01TESTTESTTESTTESTTEST${String(++n).padStart(4, '0')}`;
  const dir = path.join(root, 'userData', 'file-cache', id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, receivedName(name)), 'not a real program');
  return id;
}
const win = { skip: process.platform !== 'win32' && 'Windows only' };
const zone = (p: string) => { try { return fs.readFileSync(`${p}:Zone.Identifier`, 'utf8'); } catch { return null; } };

const RUN = ['setup.exe', 'SETUP.EXE', 'drawing.pdf.exe', 'setup.exe. ', 'iso\u202efdp.exe', 'run.bat', 'run.ps1', 'a.vbs', 'a.js', 'a.hta', 'a.msi', 'a.lnk', 'a.url', 'a.reg', 'a.iso', 'a.lsp', 'a.vlx', 'a.arx', 'a.scr',
  'setup.exe:drawing.pdf', 'drawing.pdf:setup.exe', `${'x'.repeat(146)}.exe.pdf`.replace('.pdf', ''), `${'x'.repeat(200)}.exe`];
const OPEN = ['plan.dwg', 'plan.dgn', 'plan.pdf', 'list.xlsx', 'list.xlsm', 'note.docx', 'pack.zip', 'a.setup.exe.pdf', `${'x'.repeat(146)}.exe.pdf`, 'Read me'];

test('Open on a file from chat never starts a program: it is shown in its folder', async () => {
  for (const name of RUN) {
    calls.length = 0;
    assert.equal(await openFile(access, received(name), name), 'folder', name);
    assert.deepEqual(calls.map((c) => c[0]), ['folder'], name);
    assert.ok(fs.existsSync(calls[0][1]), `${name}: the file shown is there`);
  }
});

test('drawings, documents and archives open as before', async () => {
  for (const name of OPEN) {
    calls.length = 0;
    assert.equal(await openFile(access, received(name), name), 'opened', name);
    assert.deepEqual(calls.map((c) => c[0]), ['open'], name);
  }
});

test('a kind that no program opens is shown in its folder, as before', async () => {
  calls.length = 0;
  assert.equal(await openFile(access, received('a.nothing'), 'a.nothing'), 'opened');
  assert.deepEqual(calls.map((c) => c[0]), ['open', 'folder']);
});

test('Open in the default app (the viewer) follows the same rule, for bytes and for a hub file', async () => {
  const file = path.join(root, 'cached'); fs.writeFileSync(file, 'x');
  for (const src of [{ data: bytes }, { path: file }]) {
    for (const name of RUN) { calls.length = 0; assert.equal(await openTempCopy(name, src), 'folder', name); assert.deepEqual(calls.map((c) => c[0]), ['folder'], name); }
    for (const name of OPEN) { calls.length = 0; assert.equal(await openTempCopy(name, src), 'opened', name); assert.deepEqual(calls.map((c) => c[0]), ['open'], name); }
  }
});

test('Save shows the file and starts nothing; the name on disk cannot mislead or name a stream', async () => {
  for (const name of [...RUN, ...OPEN, 'a.b:c', '..', 'CON.pdf']) {
    calls.length = 0;
    for (const p of [await saveFile(access, received(name), name), await saveBytes(name, { data: bytes })]) {
      assert.equal(path.dirname(p), downloads, name);
      assert.ok(fs.readdirSync(downloads).includes(path.basename(p)), `${JSON.stringify(name)} is a file of its own`);
      assert.doesNotMatch(path.basename(p), /[:\u202a-\u202e\u2066-\u2069]|[. ]$|^con\./i, name);
    }
    assert.deepEqual(calls.map((c) => c[0]), ['folder', 'folder'], name);
  }
});

test('a long name keeps its ending', () => {
  assert.equal(receivedName(`${'x'.repeat(200)}.exe`), `${'x'.repeat(146)}.exe`);
  assert.equal(receivedName(`${'x'.repeat(146)}.exe.pdf`).endsWith('.pdf'), true);
  assert.equal(receivedName('राम\u200dकी फ़ाइल.pdf'), 'राम\u200dकी फ़ाइल.pdf', 'joiners that Hindi and Tamil need stay');
});

test('received files are marked as coming from elsewhere, on every way to disk', win, async () => {
  const mark = '[ZoneTransfer]\r\nZoneId=3\r\n';
  const at = () => calls.at(-1)![1];
  await openFile(access, received('m.pdf'), 'm.pdf'); assert.equal(zone(at()), mark, 'opened from the cache');
  await openTempCopy('m.pdf', { data: bytes }); assert.equal(zone(at()), mark, 'the viewer copy');
  assert.equal(zone(await saveFile(access, received('m2.pdf'), 'm2.pdf')), mark, 'saved');
  assert.equal(zone(await saveBytes('m3.pdf', { data: bytes })), mark, 'saved from the viewer');
  assert.equal(zone(await saveSupportFile(access, received('m4.exe'), 'T-1', ['m4.exe'])), mark, 'support session');
});

test('a drive that cannot hold the mark, or another system, does not stop the file', async () => {
  await markReceived(path.join(root, 'no-such-folder', 'a.pdf'));
  const p = path.join(root, 'other.pdf'); fs.writeFileSync(p, 'x');
  await markReceived(p, 'linux');
  assert.equal(zone(p), null);
  await markReceived(p, 'win32', async () => { throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' }); });
});

test('a share path in a message is opened only when it is a document, never a program', async () => {
  const opened: string[] = [];
  const d = new Drives({ platform: 'win32', read: async () => [], reach: async () => true, stat: async () => ({ isFile: () => true, isDirectory: () => false }) as fs.Stats, open: async (p) => { opened.push(p); return ''; } });
  const { RUNNABLE_TYPES } = await import('@dex/core/runnable');
  for (const name of [...RUNNABLE_TYPES.map((x) => `a.${x}`), 'a.pdf.exe', 'a.exe.', 'a.exe:b.pdf', 'a.pdf:b.exe']) await assert.rejects(d.openFile(`\\\\fs01\\jobs\\${name}`), Error, name);
  assert.deepEqual(opened, []);
  await d.openFile('\\\\fs01\\jobs\\plan.dwg');
  assert.equal(opened.length, 1);
});

test('another name for a stored file (Windows\' short names) does not hide what it is', win, async (t) => {
  // "evil test.settingcontent-ms" also answers to EVILTE~1.SET: the name on disk decides
  const id = received('evil test.settingcontent-ms');
  const alias = fs.existsSync(path.join(root, 'userData', 'file-cache', id, 'EVILTE~1.SET'));
  if (!alias) { t.skip('this drive keeps no short names'); return; }
  calls.length = 0;
  assert.equal(await openFile(access, id, 'EVILTE~1.SET'), 'folder');
  assert.deepEqual(calls.map((c) => c[0]), ['folder']);
});

test('the name on disk is checked as well as the name asked for', async () => {
  const shell = { openPath: async (p: string) => { calls.push(['open', p]); return ''; }, showItemInFolder: (p: string) => { calls.push(['folder', p]); } };
  const f = path.join(root, 'plan.pdf');
  fs.writeFileSync(f, 'x');
  const open = (deps: object) => { calls.length = 0; return openReceived(f, 'plan.pdf', shell, deps); };
  assert.equal((await open({ realpath: async () => path.join(root, 'plan.exe') })).how, 'folder');
  assert.deepEqual(calls.map((c) => c[0]), ['folder']);
  assert.equal((await open({ realpath: async () => path.join(root, 'plan.pdf') })).how, 'opened');
  // a drive that cannot answer: the folder's own list does, and a name that is not in it is not opened
  const no = async () => { throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' }); };
  assert.equal((await open({ realpath: no })).how, 'opened');
  assert.equal((await open({ realpath: no, readdir: async () => ['plan.exe'] })).how, 'folder');
});

test('a file id that is not one is refused before any path is made of it', async () => {
  fs.mkdirSync(path.join(root, 'userData', 'elsewhere'), { recursive: true });
  fs.writeFileSync(path.join(root, 'userData', 'elsewhere', 'plan.pdf'), 'x');
  calls.length = 0;
  for (const id of ['../elsewhere', '..\\elsewhere', '', 'C:\\Windows', '01TESTTESTTESTTESTTEST0001/..', '01testtesttesttesttest0001']) {
    await assert.rejects(openFile(access, id, 'plan.pdf'), /That file cannot be opened here/, id);
    await assert.rejects(saveFile(access, id, 'plan.pdf'), /That file cannot be opened here/, id);
    await assert.rejects(async () => cachedFile(access, id, 'plan.pdf'), /That file cannot be opened here/, id);
  }
  assert.deepEqual(calls, []);
});

test('a document that can hold macros is opened only with its mark; everything else opens either way', async () => {
  const shell = { openPath: async (p: string) => { calls.push(['open', p]); return ''; }, showItemInFolder: (p: string) => { calls.push(['folder', p]); } };
  const open = async (name: string, marked: boolean) => {
    const f = path.join(root, name);
    fs.writeFileSync(f, 'x');
    calls.length = 0;
    return (await openReceived(f, name, shell, { mark: async () => marked })).how;
  };
  for (const ext of ['docm', 'xlsm', 'xlsb', 'pptm', 'dotm', 'xltm', 'mdb', 'accdb', 'doc', 'xls', 'ppt']) {
    assert.equal(await open(`a.${ext}`, false), 'unmarked', ext);
    assert.deepEqual(calls.map((c) => c[0]), ['folder'], ext);
    assert.equal(await open(`a.${ext}`, true), 'opened', ext);
  }
  for (const ext of ['docx', 'xlsx', 'pdf', 'dwg', 'dgn', 'zip', 'msg']) assert.equal(await open(`a.${ext}`, false), 'opened', ext);
  assert.equal(await open('a.exe', false), 'folder', 'a program is told as a program');
});

test('marking says whether it worked, and is content with a mark that is already there', async () => {
  const f = path.join(root, 'marked.xlsm');
  fs.writeFileSync(f, 'x');
  const fails = async () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); };
  assert.equal(await markReceived(f, 'linux'), true, 'other systems have no such mark: nothing is missing');
  const logged = () => appLog.recent(50, 'main').filter((l) => /could not be marked/.test(l.msg));
  const before = logged().length;
  assert.equal(await markReceived(f, 'win32', fails), false);
  assert.equal(logged().length, before + 1, 'a mark that failed is in the app\'s log');
  assert.deepEqual([logged().at(-1)!.level, logged().at(-1)!.extra], ['warn', { kind: '.xlsm', code: 'EPERM' }], 'why, and without the file\'s name');
  if (process.platform !== 'win32') return;
  assert.equal(await markReceived(f), true);
  fs.chmodSync(f, 0o444); // read-only: Windows refuses a second mark, and the first is still good
  assert.equal(await markReceived(f), true);
  fs.chmodSync(f, 0o666);
  const held = fs.openSync(f, 'r+'); // open in another program
  assert.equal(await markReceived(f), true);
  fs.closeSync(held);
});

// ------------------------------------------------------------------ every way out of the main process
/**
 * Every line of a source that can start something: any use of Electron's shell except the harmless
 * ones, whatever it is called there (import as, const s = shell, const { openPath } = shell), and any use of
 * child_process or a utility process. Read from the syntax tree, so a new name or a line break hides nothing.
 */
function waysOut(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const out = new Map<number, string>(); // by line, so a second copy of an allowed line counts too
  const watched = new Set<string>();
  const add = (n: ts.Node) => { const { line } = sf.getLineAndCharacterOfPosition(n.getStart()); out.set(line, `${file}: ${text.split(/\r?\n/)[line].trim()}`); };
  const harmless = /^(showItemInFolder|beep|readShortcutLink|writeShortcutLink)$/;
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || st.importClause?.isTypeOnly) continue;
    const from = (st.moduleSpecifier as ts.StringLiteral).text;
    const proc = /^(node:)?child_process$/.test(from);
    if (!proc && from !== 'electron') continue;
    const c = st.importClause;
    if (c?.name) watched.add(c.name.text);
    const b = c?.namedBindings;
    if (b && ts.isNamespaceImport(b)) watched.add(b.name.text);
    if (b && ts.isNamedImports(b)) for (const e of b.elements) if (!e.isTypeOnly && (proc || (e.propertyName ?? e.name).text === 'shell')) watched.add(e.name.text);
  }
  const types = new Set(['ChildProcess', 'ChildProcessWithoutNullStreams']);
  const walk = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) || ts.isTypeNode(n)) return;
    if (ts.isIdentifier(n)) {
      const up = n.parent;
      const isName = (ts.isPropertyAccessExpression(up) && up.name === n) || (ts.isPropertyAssignment(up) && up.name === n) || ts.isParameter(up) && up.name === n;
      if (watched.has(n.text) && !types.has(n.text) && !isName && !(ts.isPropertyAccessExpression(up) && harmless.test(up.name.text))) add(n);
      if (/^(openPath|openExternal|utilityProcess)$/.test(n.text) && !ts.isMethodSignature(up)) add(n);
    }
    // a module fetched by name at run time, or the property reached by a string
    if (ts.isStringLiteralLike(n) && /^((node:)?child_process|electron|openPath|openExternal)$/.test(n.text)) add(n);
    ts.forEachChild(n, walk);
  };
  walk(sf);
  return [...out.values()];
}

test('the check on ways out sees through other names', () => {
  const seen = (text: string) => waysOut('x.ts', text).length;
  assert.equal(seen("import { shell as s } from 'electron';\nvoid s.openPath(p);"), 1);
  assert.equal(seen("import { shell } from 'electron';\nconst s = shell;\nvoid s['openPath'](p);"), 2);
  assert.equal(seen("import { shell } from 'electron';\nconst { openPath } = shell;"), 1);
  assert.equal(seen("import * as e from 'electron';\nvoid e.shell\n  .openExternal(u);"), 2);
  assert.equal(seen("import { exec as run } from 'child_process';\nrun(p);"), 1);
  assert.equal(seen("const cp = await import('node:child_process');"), 1);
  assert.equal(seen("import { shell } from 'electron';\nshell.showItemInFolder(p);"), 0);
  assert.equal(seen("import type { ChildProcess } from 'node:child_process';\nlet c: ChildProcess;"), 0);
});

test('nothing else in the main process starts a file, a link or a program unchecked', () => {
  const src = path.join(import.meta.dirname, '..', 'src');
  const files = ['main', 'preload'].flatMap((d) => (fs.readdirSync(path.join(src, d), { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => path.posix.join(d, f.replaceAll('\\', '/'))));
  assert.ok(files.some((f) => f.startsWith('main/assist/')), 'folders inside are read too');
  const found = files.flatMap((f) => waysOut(f, fs.readFileSync(path.join(src, f), 'utf8')));
  // each with the reason it cannot start a received file
  const ok: Array<RegExp | [RegExp, number]> = [
    /^main\/opening\.ts: const error = await shell\.openPath\(file\);$/, // behind the checks
    /^main\/(files|viewer)\.ts: .*await openReceived\(/, /^main\/(files|viewer)\.ts: .*await openReceived\(/, // the shell handed to them
    [/^main\/main\.ts: open: \(p\) => shell\.openPath\(p\),$/, 2], // drives.ts (its own list of documents; folders) and maildraft.ts (always .eml)
    /^main\/main\.ts: ipcMain\.handle\('assist:open-folder'.* shell\.openPath\(supportFolder\(t\)\)/, // the support folder itself
    [/^main\/main\.ts: .*if \(\/\^https\?:\\\/\\\/\/\.test\(url\)\) void shell\.openExternal\(url\);/, 2], // links: web addresses only
    /^main\/main\.ts: const answer = await zohoSignIn\(/, // zoho.ts allows Zoho's https address only
    /^main\/main\.ts: ipcMain\.handle\('mail:to'.*!mailtoOk\(url\)\) throw/, // mailto: only
    /^main\/main\.ts: spawn\(exe, \[p\],/, /^main\/slate\.ts: const child = spawn\(exe, \[file\],/, // Slate, a text editor, shows the text
    [/^main\/slate\.ts: .*shell\.openPath\(file\)/, 2], // a note, always .md
    [/^main\/tools\.ts: .*await shell\.openExternal\(url\);/, 2], // web, mail and the office's own tools (allowed schemes)
    /^main\/tools\.ts: execFile\('reg', \['query',/, /^main\/account\.ts: execFile\('powershell\.exe'/, /^main\/drives\.ts: execFile\(comspec,/, // questions to Windows, fixed text
    /^main\/winfocus\.ts: child = spawn\('powershell\.exe',/, /^main\/assist\/service\.ts: execFile\(file, args,/, // the app's own fixed scripts
    [/^main\/assist\/linux\.ts: .*spawn(Sync)?\('xdotool',/, 2], /^main\/assist\/windows\.ts: const p = spawn\(this\.exe, helperArgs\(\)/, // the remote-help helper
    /^main\/speech\.ts: const p = utilityProcess\.fork\(path\.join\(__dirname, 'speech-worker\.cjs'\)/, // a part of the app
    [/^main\/updater\.ts: spawn\((file, args|'\/bin\/sh')/, 2], // a verified update
  ];
  const left = [...found];
  const gone: string[] = [];
  for (const o of ok) {
    const [r, times] = Array.isArray(o) ? o : [o, 1];
    for (let i = 0; i < times; i++) { const at = left.findIndex((l) => r.test(l)); if (at < 0) gone.push(String(r)); else left.splice(at, 1); }
  }
  assert.deepEqual(left, [], 'a new way out: send received files through openReceived, or say here why it is safe');
  assert.deepEqual(gone, [], 'a line listed here is gone');
});

test.after(() => { fs.rmSync(root, { recursive: true, force: true }); });
