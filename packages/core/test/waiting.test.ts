import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstLine, isQuestion, workingMinutes } from '../src/waiting.ts';

const t = (date: string, hm: string) => { const [y, m, d] = date.split('-').map(Number); const [h, mi] = hm.split(':').map(Number); return new Date(y, m - 1, d, h, mi).getTime(); };
// Monday to Saturday, 09:30 to 18:30; 2026-12-07 is a Monday
const day = { start: '09:30', end: '18:30', isWorkday: (date: string) => new Date(`${date}T12:00:00`).getDay() !== 0 };

test('working minutes count only working hours on working days', () => {
  assert.equal(workingMinutes(t('2026-12-07', '10:00'), t('2026-12-07', '12:00'), day), 120);
  // before the start and after the end do not count
  assert.equal(workingMinutes(t('2026-12-07', '08:00'), t('2026-12-07', '10:30'), day), 60);
  assert.equal(workingMinutes(t('2026-12-07', '18:00'), t('2026-12-08', '10:00'), day), 60);
  // Saturday evening to Monday morning: Sunday is not a working day
  assert.equal(workingMinutes(t('2026-12-12', '18:00'), t('2026-12-14', '10:30'), day), 90);
  assert.equal(workingMinutes(t('2026-12-07', '12:00'), t('2026-12-07', '10:00'), day), 0);
  assert.equal(workingMinutes(t('2026-12-07', '10:00'), t('2026-12-07', '12:00'), { ...day, end: '09:00' }), 0);
});

test('a question is a message whose last sentence ends with a question mark', () => {
  assert.ok(isQuestion('Is the GA ready?'));
  assert.ok(isQuestion('Can you check "line 6-P-1001"?  '));
  assert.ok(isQuestion('Thanks. Which revision did they approve?)'));
  assert.ok(!isQuestion('Is it ready? Send it when it is.'));
  assert.ok(!isQuestion('```is this code?```'));
  assert.equal(firstLine('\n  First line\nsecond'), 'First line');
  assert.equal(firstLine('x'.repeat(200), 10).length, 10);
});
