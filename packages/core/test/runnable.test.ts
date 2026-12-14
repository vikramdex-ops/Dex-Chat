// Which files are never started from a conversation, by the ending Windows really goes by.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RUNNABLE_TYPES, holdsMacros, realExtension, runsWhenOpened, shownNotOpened, shownUnmarked } from '@dex/core/runnable';

test('programs, scripts, installers, shortcuts and disk images are never opened', () => {
  for (const ext of ['exe', 'com', 'scr', 'pif', 'bat', 'cmd', 'ps1', 'ps1xml', 'psm1', 'psd1', 'psc1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'msi', 'msp', 'mst',
    'lnk', 'url', 'reg', 'cpl', 'jar', 'msc', 'appref-ms', 'application', 'chm', 'settingcontent-ms', 'library-ms', 'iso', 'img', 'vhd', 'vhdx', 'scf', 'sct', 'py', 'xll',
    'lsp', 'fas', 'vlx', 'arx', 'mnl', 'dvb', 'mvba', 'apk']) assert.equal(runsWhenOpened(`file.${ext}`), true, ext);
});

test('drawings, documents and archives still open', () => {
  for (const ext of ['dwg', 'dxf', 'dwt', 'dws', 'dgn', 'i01', 'cel', 'rvt', 'ifc', 'nwd', 'nwc', 'nwf', 'pcf', 'idf', 'stp', 'step', 'pdf', 'docx', 'doc', 'docm', 'xlsx', 'xls', 'xlsm', 'xlsb',
    'csv', 'pptx', 'ppt', 'rtf', 'txt', 'md', 'log', 'out', 'c2', 'accdb', 'mdb', 'mpp', 'xer', 'zip', '7z', 'rar', 'tar', 'gz', 'png', 'jpg', 'tif', 'mp4', 'msg', 'eml', 'ctb', 'stb', 'lin', 'shx', 'pc3'])
    assert.equal(runsWhenOpened(`file.${ext}`), false, ext);
  assert.equal(runsWhenOpened('README'), false);
  assert.equal(runsWhenOpened(''), false);
  assert.equal(runsWhenOpened('exe'), false, 'a name without an ending');
});

test('tricks with the name do not hide the real ending', () => {
  for (const name of ['drawing.pdf.exe', 'SETUP.EXE', 'setup.exe.', 'setup.exe. . ', 'setup.exe   ', 'setup.exe\u00a0', 'iso \u202efdp.exe', 'a\u202egpj.scr', 'setup.e\u200bxe', 'setup.exe\u200f',
    'drawing.pdf                                                                    .exe', 'setup.exe::$DATA', 'setup.exe:drawing.pdf', 'drawing.pdf:setup.exe', 'folder\\run.bat', 'folder/run.bat', 'setup.exe\u0000'])
    assert.equal(runsWhenOpened(name), true, JSON.stringify(name));
  assert.equal(runsWhenOpened('setup.exe.pdf'), false, 'a PDF, whatever comes before');
  assert.equal(realExtension('Line 12.5 plan.DWG '), 'dwg');
});

test('the message names the file without characters that turn it round, and says why', () => {
  assert.equal(shownNotOpened('iso\u202efdp.exe'), 'isofdp.exe is shown in its folder. Files of this kind can run on your PC, so Dexterity Connect does not open them.');
  assert.equal(new Set(RUNNABLE_TYPES).size, RUNNABLE_TYPES.length);
});

// What Windows and Office themselves register an "open" for that installs, sets up or runs something
// (read from a Windows 10 office PC's file associations, 13 Dec 2026).
test('files that Windows or Office acts on at a double-click are never opened', () => {
  for (const ext of ['ppkg', 'vsto', 'appcontent-ms', 'wsb', 'xla', 'xlam', 'ppa', 'ppam', // named by the review
    'wsl', 'mlc', 'webpnp', 'printerexport', 'wcx', 'pbk', 'msrcincident', 'key', 'prf', 'rat', 'msstyles', 'accountpicture-ms', 'ms-windows-store-license', 'imesx', 'dctx', 'dctxc', 'isu', 'xaml', 'pfx', 'p12',
    'accda', 'accdu', 'accdc', 'accdw', 'mda', 'mdz', 'maf', 'mag', 'mam', 'maq', 'mar', 'mas', 'mat', 'mau', 'mav', 'maw', 'wiz', 'pwz', 'odc', 'xsn'])
    assert.equal(runsWhenOpened(`file.${ext}`), true, ext);
});

test('a name that ends in a {GUID} is handed to whatever Windows registered under it: never opened', () => {
  for (const name of ['Drawings.{ED7BA470-8E54-465E-825C-99712043E01C}', 'Drawings {ED7BA470-8E54-465E-825C-99712043E01C}', 'plan.pdf.{00020820-0000-0000-c000-000000000046}', 'plan.{00020820-0000-0000-C000-000000000046}. ', 'x:y.{00020820-0000-0000-C000-000000000046}'])
    assert.equal(runsWhenOpened(name), true, name);
  for (const name of ['{00020820-0000-0000-C000-000000000046}.pdf', 'rev {A}', 'plan.{A}.dwg']) assert.equal(runsWhenOpened(name), false, name);
});

test('documents that can hold macros are known, and still open', () => {
  for (const ext of ['docm', 'xlsm', 'xlsb', 'pptm', 'dotm', 'xltm', 'mdb', 'accdb', 'doc', 'xls', 'ppt', 'dot', 'xlt', 'ppsm', 'potm', 'sldm']) {
    assert.equal(holdsMacros(`file.${ext.toUpperCase()}`), true, ext);
    assert.equal(runsWhenOpened(`file.${ext}`), false, ext);
  }
  for (const ext of ['docx', 'xlsx', 'pptx', 'pdf', 'dwg', 'dgn', 'zip', 'csv', 'rtf']) assert.equal(holdsMacros(`file.${ext}`), false, ext);
  assert.match(shownUnmarked('list.xlsm'), /^list\.xlsm is shown in its folder\. .*macros/);
});
