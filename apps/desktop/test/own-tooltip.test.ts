// The app's own tooltip (where it goes, when it shows, what it says and what a screen reader keeps), and
// the one scroll bar treatment: no screen switches an element back to the system's bar.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GAP, MARGIN, SHOW_DELAY, WARM_FOR, anchorBox, keyCaps, placeTip, plain, repeatsLabel, showDelay, titleRole } from '../src/renderer/tooltip-logic.ts';

const VIEW = { width: 1280, height: 800 };
const TIP = { width: 120, height: 28 };

test('the tooltip sits above, centred, when there is room', () => {
  const at = placeTip({ left: 600, top: 400, width: 32, height: 32 }, TIP, VIEW);
  assert.deepEqual(at, { left: 600 + 16 - 60, top: 400 - GAP - 28, side: 'top' });
});

test('it flips below under the title bar, and above again at the bottom edge when below is wanted', () => {
  assert.equal(placeTip({ left: 600, top: 6, width: 32, height: 32 }, TIP, VIEW).side, 'bottom');
  assert.equal(placeTip({ left: 600, top: 6, width: 32, height: 32 }, TIP, VIEW).top, 6 + 32 + GAP);
  assert.equal(placeTip({ left: 600, top: 770, width: 32, height: 24 }, TIP, VIEW, 'bottom').side, 'top');
});

test('it is pushed inside the window at every edge, never cut off', () => {
  const corners = [{ left: 0, top: 0 }, { left: 1260, top: 0 }, { left: 0, top: 780 }, { left: 1260, top: 780 }];
  for (const c of corners) for (const want of ['top', 'bottom', 'left', 'right'] as const) {
    const at = placeTip({ ...c, width: 20, height: 20 }, TIP, VIEW, want);
    assert.ok(at.left >= MARGIN && at.left + TIP.width <= VIEW.width - MARGIN, `left ${at.left} for ${JSON.stringify(c)} ${want}`);
    assert.ok(at.top >= MARGIN && at.top + TIP.height <= VIEW.height - MARGIN, `top ${at.top} for ${JSON.stringify(c)} ${want}`);
  }
});

test('beside a tool column: right when asked, left when the window ends there', () => {
  assert.equal(placeTip({ left: 10, top: 300, width: 36, height: 36 }, TIP, VIEW, 'right').side, 'right');
  assert.equal(placeTip({ left: 10, top: 300, width: 36, height: 36 }, TIP, VIEW, 'right').left, 10 + 36 + GAP);
  assert.equal(placeTip({ left: 1230, top: 300, width: 36, height: 36 }, TIP, VIEW, 'right').side, 'left');
});

test('a window too small for any side still gets the tooltip inside it', () => {
  const at = placeTip({ left: 40, top: 10, width: 60, height: 20 }, TIP, { width: 140, height: 40 });
  assert.ok(at.left >= MARGIN && at.top >= MARGIN);
});

test('a long row or a tall card is tipped by the pointer, a button at its middle', () => {
  const button = { left: 100, top: 100, width: 32, height: 32 };
  assert.deepEqual(anchorBox(button, { x: 110, y: 110 }), button);
  const row = anchorBox({ left: 0, top: 200, width: 900, height: 40 }, { x: 700, y: 220 });
  assert.deepEqual(row, { left: 688, top: 200, width: 24, height: 40 });
  const card = anchorBox({ left: 100, top: 100, width: 200, height: 300 }, { x: 150, y: 398 });
  assert.deepEqual(card, { left: 100, top: 376, width: 200, height: 24 });
  // from the keyboard there is no pointer: the whole thing
  assert.equal(anchorBox({ left: 0, top: 200, width: 900, height: 40 }, null).width, 900);
});

test('it waits before showing, but not when another has just gone', () => {
  assert.equal(showDelay(10_000, false, -1e9), SHOW_DELAY);
  assert.ok(SHOW_DELAY >= 400 && SHOW_DELAY <= 500);
  assert.equal(showDelay(10_000, true, -1e9), 0);
  assert.equal(showDelay(10_000, false, 10_000 - WARM_FOR + 1), 0);
  assert.equal(showDelay(10_000, false, 10_000 - WARM_FOR), SHOW_DELAY);
});

test('no tooltip that only repeats the readable label; one for a cut-off label', () => {
  assert.equal(repeatsLabel('Save', ' save ', false), true);
  assert.equal(repeatsLabel('Piping  isometrics\nArea 4', 'Piping isometrics Area 4', false), true);
  assert.equal(repeatsLabel('P-12513 Refinery revamp', 'P-12513 Refinery revamp', true), false);
  assert.equal(repeatsLabel('Save the drawing', 'Save', false), false);
  assert.equal(repeatsLabel('Close', '', false), false);
  assert.equal(plain('Loading…'), 'loading');
});

test('a shortcut is split into its keys', () => {
  assert.deepEqual(keyCaps('Ctrl+Shift+K'), ['Ctrl', 'Shift', 'K']);
  assert.deepEqual(keyCaps('Ctrl + +'), ['Ctrl', '+']);
  assert.deepEqual(keyCaps('Esc'), ['Esc']);
  assert.deepEqual(keyCaps(undefined), []);
});

test('a title that was the only name becomes the name; beside another name it is the description', () => {
  const none = { ariaLabel: false, labelledBy: false, text: false, altImage: false, label: false };
  assert.equal(titleRole(none), 'name');
  for (const k of Object.keys(none) as Array<keyof typeof none>) assert.equal(titleRole({ ...none, [k]: true }), 'description', k);
});

const ROOT = path.join(import.meta.dirname, '../src/renderer');
const sheets = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sheets(path.join(dir, e.name)) : /\.css$/.test(e.name) ? [path.join(dir, e.name)] : []));

test('no screen switches an element back to the system scroll bar', () => {
  const found: string[] = [];
  for (const f of sheets(ROOT)) {
    if (path.basename(f) === 'scrollbars.css') continue;
    fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
      if (/scrollbar-width:\s*(thin|auto)|scrollbar-color:/.test(line)) found.push(`${path.relative(ROOT, f)}:${i + 1}`);
    });
  }
  assert.deepEqual(found, [], 'scrollbars.css draws every scroll bar; in Chromium scrollbar-width / scrollbar-color on an element turns that off (scrollbar-width: none to hide one is fine)');
});

test('the tooltip is started once for the window, beside the toasts', () => {
  const ui = fs.readFileSync(path.join(ROOT, 'ui.tsx'), 'utf8');
  assert.match(ui, /useEffect\(\(\) => installTooltips\(\), \[\]\)/);
  assert.match(ui, /import '\.\/tooltip\.css'/);
  assert.match(ui, /import '\.\/scrollbars\.css'/);
});
