// "A newer revision is in this folder" on share-path cards (feature C2; docs/NEWER-REVISION.md): what counts as a
// revision in a file name, their order, and which sibling is the same file at a higher revision.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newerRevision, revisionOf } from '../src/sharepaths.ts';

test('revision tokens are read from the usual ways of writing them; a bare letter or a word is not one', () => {
  const rev = (n: string) => revisionOf(n)?.rev ?? null;
  assert.equal(rev('ISO-1001 Rev B.pdf'), 'B');
  assert.equal(rev('ISO-1001_RevC.pdf'), 'C');
  assert.equal(rev('ISO-1001 Rev.C.pdf'), 'C');
  assert.equal(rev('ISO-1001-REV-0.dwg'), '0');
  assert.equal(rev('GA-12 Revision 2.pdf'), '2');
  assert.equal(rev('P12513-LL-001_R2.xlsx'), '2');
  assert.equal(rev('ISO-1001 rev aa.pdf'), 'AA');
  for (const n of ['PUMP-A.pdf', 'ISO-1001.pdf', 'Review notes.docx', 'Revised layout.pdf', 'Previous rev.pdf', 'ISO-R1001.pdf', 'Rev B', 'Rev B.']) {
    assert.equal(rev(n), null, n);
  }
  // the last token is the revision; the rest of the name is the key, whatever the separators
  assert.equal(revisionOf('ISO-1001 Rev B.pdf')!.key, revisionOf('iso_1001_RevC.PDF')!.key);
  assert.equal(revisionOf('ISO-1001_RevC.PDF')!.ext, 'pdf');
  assert.notEqual(revisionOf('ISO-1001 Rev B.pdf')!.key, revisionOf('ISO-1002 Rev C.pdf')!.key);
  assert.notEqual(revisionOf('ISO-1001 Rev B.pdf')!.key, revisionOf('ISO-1001 Rev C markup.pdf')!.key);
});

test('order: letters in order, then numbers; AA after Z', () => {
  const r = (x: string) => revisionOf(`X Rev ${x}.pdf`)!.rank;
  assert.ok(r('A') < r('B') && r('B') < r('Z') && r('Z') < r('AA'));
  assert.ok(r('AA') < r('0') && r('0') < r('1') && r('9') < r('10'));
});

test('the highest revision of the same file and type in the folder; nothing when there is none', () => {
  const folder = ['ISO-1001 Rev A.pdf', 'ISO-1001 Rev B.pdf', 'ISO-1001 Rev C.pdf', 'ISO-1001 Rev D.dwg', 'ISO-1002 Rev F.pdf', 'ISO-1001 Rev E markup.pdf', 'notes.txt'];
  assert.deepEqual(newerRevision('ISO-1001 Rev B.pdf', folder), { name: 'ISO-1001 Rev C.pdf', rev: 'C' });
  assert.equal(newerRevision('ISO-1001 Rev C.pdf', folder), null, 'already the highest PDF');
  assert.equal(newerRevision('ISO-1001.pdf', folder), null, 'no revision in the name');
  assert.deepEqual(newerRevision('ISO-1001 Rev C.pdf', [...folder, 'ISO-1001_Rev_0.pdf', 'ISO-1001 REV 1.pdf']), { name: 'ISO-1001 REV 1.pdf', rev: '1' });
  assert.equal(newerRevision('PUMP-A.pdf', ['PUMP-B.pdf']), null, 'a bare letter is never guessed at');
  // the card's own file gone (moved to superseded): still pointed at what is there now
  assert.deepEqual(newerRevision('ISO-1001 Rev B.pdf', ['ISO-1001 Rev C.pdf']), { name: 'ISO-1001 Rev C.pdf', rev: 'C' });
});
