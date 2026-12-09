import test from 'node:test';
import assert from 'node:assert/strict';
import { backdropOf, isBackdropPicture, tileBackdrop } from '../src/renderer/rooms/backgrounds.ts';

const PICTURE = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';

test('what is told to the others: an office background or your picture, never "as it is" or blur', () => {
  assert.equal(backdropOf('none'), undefined);
  assert.equal(backdropOf('blur'), undefined);
  assert.equal(backdropOf('blueprint'), 'blueprint');
  assert.equal(backdropOf('drafting'), 'drafting');
  assert.equal(backdropOf('studio'), 'studio');
  assert.equal(backdropOf('custom'), 'custom');
});

test('camera off: the tile shows the chosen background', () => {
  for (const b of ['drafting', 'blueprint', 'studio']) assert.equal(tileBackdrop({ hasVideo: false, backdrop: b }), b);
});

test('camera on: the picture already carries the background, the tile adds nothing', () => {
  assert.equal(tileBackdrop({ hasVideo: true, backdrop: 'blueprint' }), null);
});

test('"as it is" and blur keep the plain tile; so does a name this app does not know', () => {
  assert.equal(tileBackdrop({ hasVideo: false }), null);
  assert.equal(tileBackdrop({ hasVideo: false, backdrop: null }), null);
  assert.equal(tileBackdrop({ hasVideo: false, backdrop: 'blur' }), null);
  assert.equal(tileBackdrop({ hasVideo: false, backdrop: 'none' }), null);
  assert.equal(tileBackdrop({ hasVideo: false, backdrop: 'url(x)' }), null);
});

test('a seat on hold keeps its hold tile', () => {
  assert.equal(tileBackdrop({ hasVideo: false, held: true, backdrop: 'blueprint' }), null);
});

test('"your picture" shows only once the picture is there, and only a small JPEG is taken', () => {
  assert.equal(tileBackdrop({ hasVideo: false, backdrop: 'custom' }), null);
  assert.equal(tileBackdrop({ hasVideo: false, backdrop: 'custom', picture: PICTURE }), 'custom');
  assert.equal(tileBackdrop({ hasVideo: false, backdrop: 'custom', picture: 'https://example.test/a.jpg' }), null);
  assert.equal(isBackdropPicture(PICTURE), true);
  assert.equal(isBackdropPicture('data:image/svg+xml;base64,AAAA'), false);
  assert.equal(isBackdropPicture('data:image/jpeg;base64,AAAA") , url("x'), false);
  assert.equal(isBackdropPicture(`data:image/jpeg;base64,${'A'.repeat(60_001)}`), false);
  assert.equal(isBackdropPicture(undefined), false);
});
