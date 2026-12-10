// The project (job) number read out of a Space's name or description.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JOB_RE, JOB_ONLY, cleanProject, projectFromText } from '../src/project.ts';

const found = (s: string) => s.match(JOB_RE)?.[0] ?? null;

test('a job number is found inside other text', () => {
  assert.equal(found('P12513 Piping'), 'P12513');
  assert.equal(found('Stress P-12'), 'P-12');
  assert.equal(found('Job J4410 isos'), 'J4410');
  assert.equal(found('P-12513 · Weekly review'), 'P-12513');
  assert.equal(found('Queries (P-700). Thursdays'), 'P-700');
  assert.equal(found('FST/P-12513 as-built'), 'P-12513');
  assert.deepEqual(projectFromText('Flare', 'Queries about J4410 flare header'), { project: 'J4410', topic: 'Queries about J4410 flare header' });
});

test('ordinary words, plain numbers and pieces of longer codes are not job numbers', () => {
  for (const s of [
    'Piping', 'Lunch at 12', 'Year 2026 plan', 'p-12513 lower case', 'Rev B', 'A4 sheets', 'Unit 3 and 4',
    'PIPE-12', 'ABCD1234', 'P-1234567', 'P-1', 'Meeting 482-913-207',
    'Line 6-P-1001-A1 queries', // a line number, not job P-1001
    'X-AB-12 register',
    'ASME B31.3 notes',
    'Stress v2.A12',
  ]) assert.equal(found(s), null, s);
  assert.deepEqual(projectFromText('Line 6-P-1001-A1', 'ASME B31.3'), { project: null, topic: 'ASME B31.3' });
});

test('a number typed by itself', () => {
  assert.deepEqual(cleanProject(' p-12513 '), { ok: true, project: 'P-12513' });
  assert.deepEqual(cleanProject(''), { ok: true, project: null });
  for (const bad of ['12513', 'PIPE-12', 'P-1', 'P 12', 'P-12 x', 'ABCD12']) assert.deepEqual(cleanProject(bad), { ok: false }, bad);
  assert.equal(JOB_ONLY.test('J4410'), true);
});
