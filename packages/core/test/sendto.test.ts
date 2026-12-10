import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parentFolder, parseShare, pathLine, sendToLink, sendToPaths } from '../src/share.ts';
import { findPaths, shareableText } from '../src/sharepaths.ts';

const exe = 'C:\\Program Files\\Dexterity Connect\\Dexterity Connect.exe';

test('Send to: the paths Explorer passed, from anywhere on the line, never the app itself', () => {
  assert.equal(sendToPaths([exe, 'X:\\Jobs\\a.pdf'], [exe]), null, 'not started from Send to');
  assert.deepEqual(sendToPaths([exe, '--share', 'X:\\J123– DM-ACF PACKAGE\\2- Piping\\ACF_MB.pdf', '\\\\nas01\\Project\\P-12'], [exe]),
    ['X:\\J123– DM-ACF PACKAGE\\2- Piping\\ACF_MB.pdf', '\\\\nas01\\Project\\P-12']);
  // Chromium puts switches first and may add its own
  assert.deepEqual(sendToPaths([exe, 'C:\\Users\\a\\b c.dwg', '--allow-file-access-from-files', '--share'], [exe]), ['C:\\Users\\a\\b c.dwg']);
  assert.deepEqual(sendToPaths([exe, '--share'], [exe]), []);
});

test('Send to: the share link carries every path whole, spaces and dashes included', () => {
  const paths = ['X:\\J123– DM-ACF PACKAGE\\2- Piping\\ACF_MB.pdf', 'C:\\Temp\\a&b #1.txt', '\\\\nas01\\Project\\P-12'];
  const req = parseShare(sendToLink(paths))!;
  assert.deepEqual(req.paths, paths);
  assert.equal(req.from, 'Explorer');
  assert.deepEqual(req.files, []);
  assert.equal(req.text, '');
  assert.deepEqual(parseShare('dexconnect://share?text=hi')!.paths, []);
});

test('Send to: a path with spaces is quoted, read whole, and sent as UNC', () => {
  const p = 'X:\\J123– DM-ACF PACKAGE\\2- Piping\\ACF_MB.pdf';
  const line = pathLine(p);
  assert.equal(line, `"${p}"`);
  assert.equal(pathLine('X:\\Jobs\\a.pdf'), 'X:\\Jobs\\a.pdf');
  const text = `Here you go\n${line}`;
  assert.deepEqual(findPaths(text).map((s) => s.path), [p]);
  assert.equal(shareableText(text, [{ letter: 'X:', root: '\\\\nas01\\Project' }]), 'Here you go\n"\\\\nas01\\Project\\J123– DM-ACF PACKAGE\\2- Piping\\ACF_MB.pdf"');
});

test('Send to: the folder a selection came from', () => {
  assert.equal(parentFolder('X:\\Jobs\\P-12\\a.pdf'), 'X:\\Jobs\\P-12');
  assert.equal(parentFolder('X:\\a.pdf'), 'X:\\');
  assert.equal(parentFolder('\\\\nas01\\Project\\P-12\\'), '\\\\nas01\\Project');
});
