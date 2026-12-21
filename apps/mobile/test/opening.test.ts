// The phone app hands received files to other apps in one place, which refuses one that would run or
// install something (the rule: packages/core/test/runnable.test.ts). The bridge itself needs a WebView,
// so for it the source is read: it may not hand a file over by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openReceived } from '../src/opening.ts';

const src = path.join(import.meta.dirname, '..', 'src');

test('a file that would run is neither fetched nor opened', async () => {
  const done: string[] = [];
  const open = (name: string) => openReceived(name, async () => { done.push('fetched'); return { path: `/cache/${name}` }; }, async (f) => { done.push(`${f.path} ${f.mime}`); }, () => 'x/y');
  for (const name of ['update.apk', 'UPDATE.APK', 'plan.pdf.apk', 'run.sh', 'setup.exe', 'a.ppkg']) await assert.rejects(open(name), /can run or install something/, name);
  assert.deepEqual(done, []);
  await open('plan.pdf');
  assert.deepEqual(done, ['fetched', '/cache/plan.pdf x/y']);
});

test('nothing else hands a file to another app', () => {
  const calls = (fs.readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'))
    .flatMap((f) => fs.readFileSync(path.join(src, f), 'utf8').split(/\r?\n/).filter((l) => /\bopenFile\b/.test(l) && /Native/.test(l)).map((l) => l.trim()));
  assert.ok(calls.length > 0);
  for (const l of calls) assert.match(l, /openReceived\(/, l);
});
