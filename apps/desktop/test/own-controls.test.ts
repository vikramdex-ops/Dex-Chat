// The app asks and tells in its own look: no screen of the renderer (which the browser app shares) calls the
// system's alert / confirm / prompt box. A question goes through confirmAction (confirm.tsx), news through a toast.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '../src/renderer');
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));

test('no system alert, confirm or prompt box in the renderer', () => {
  const found: string[] = [];
  for (const f of files(ROOT)) {
    fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
      // a call of the global (bare or on window), not a method or a function of another name (confirmAction, x.confirm)
      if (/(^|[^.\w])(window\.)?(alert|confirm|prompt)\(/.test(line.replace(/\/\/.*$/, ''))) found.push(`${path.relative(ROOT, f)}:${i + 1}`);
    });
  }
  // orgscape/seating/Arrange.tsx has its own function called confirm (confirming a seat): not the system box
  const own = found.filter((x) => !/^orgscape[\\/]seating[\\/]Arrange\.tsx:/.test(x));
  assert.deepEqual(own, [], 'use confirmAction() from confirm.tsx (or a toast) instead of the system box');
});
