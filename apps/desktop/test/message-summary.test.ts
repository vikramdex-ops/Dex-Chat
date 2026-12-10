// A notification's words (chat/message-summary.ts): every kind of message has some, so a toast is
// never blank (a shared file once showed only the sender's name).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FileInfo, Message } from '@dex/core';
import { FALLBACK_BODY, MESSAGE_KINDS, NIB_CARD_WORDS, fileTypeLabel, messageKind, notifyTitle, summarize } from '../src/renderer/chat/message-summary.ts';
import type { MessageKind } from '../src/renderer/chat/message-summary.ts';

const ctx = { preview: (b: string) => b.replace(/<@(\w+)>/g, '@$1').trim(), nameOf: (id: string) => ({ u1: 'parthiban.M', u2: 'Vikram' } as Record<string, string>)[id] ?? 'Someone' };
const file = (name: string, mime: string, size: number, id = 'F1'): FileInfo => ({ id, name, mime, size, uploaderId: 'u1', createdAt: 1 });
const msg = (p: Partial<Message> = {}): Message => ({
  id: 'M1', convId: 'C1', authorId: 'u1', body: '', parentId: null, createdAt: 1, editedAt: null, deleted: false, pinned: false,
  reactions: {}, mentions: [], replyCount: 0, lastReplyAt: null, clientId: null, files: [], forwardedFrom: null, poll: null, form: null, ...p,
});

/** One message of each kind, with no text unless the kind needs it: the hardest case for a notification. */
const SAMPLES: Record<MessageKind, Message> = {
  deleted: msg({ deleted: true }),
  locked: msg({ e2e: 'locked' }),
  system: msg({ system: { kind: 'joined', users: ['u2'] } }),
  meeting: msg({ meetCard: { kind: 'started', occurrenceId: null, title: 'Iso review', no: 'M-01', startedAt: 1, endedAt: null } }),
  poll: msg({ poll: { question: 'Lunch at 1?', options: [], multi: false, anonymous: false, closed: false } as unknown as Message['poll'] }),
  form: msg({ form: { id: 'f', title: 'Site visit', description: null, fields: [], closed: false, responses: 0, mine: null } }),
  decision: msg({ decision: { question: 'Which support?', closed: false, started: 0, finished: 0, depth: 1 } as unknown as Message['decision'] }),
  botflow: msg({ botflow: { kind: 'step', botId: 'b', sessionId: null, ownerId: null, title: 'Leave request' } as unknown as Message['botflow'] }),
  miniapp: msg({ miniapp: { name: 'Line list' } as unknown as Message['miniapp'] }),
  nib: msg({ nib: { kind: 'leave', ref: 'r1' } }),
  ref: msg({ ref: { kind: 'file', authorId: 'u2', access: true, file: file('GA.pdf', 'application/pdf', 2_400_000) } }),
  voice: msg({ files: [file('Voice note 12s.webm', 'audio/webm', 40_000)] }),
  video: msg({ files: [file('Screen recording 1m05s.webm', 'video/webm', 3_000_000)] }),
  image: msg({ files: [file('site.jpg', 'image/jpeg', 800_000)] }),
  images: msg({ files: [file('a.png', 'image/png', 1000, 'F1'), file('b.png', 'image/png', 1000, 'F2')] }),
  file: msg({ files: [file('Local Element Forces.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 56_000)] }),
  files: msg({ files: [file('A.pdf', 'application/pdf', 1_000_000, 'F1'), file('B.dwg', 'application/acad', 200_000, 'F2'), file('C.i01', 'application/octet-stream', 50_000, 'F3')] }),
  sticker: msg({ body: '[[sticker:abcdefghij12]]' }),
  action: msg({ actionPoint: { id: 'a', convId: 'C1', occurrenceId: null, n: 3, text: 'Send the GA', sealed: false } as unknown as Message['actionPoint'] }),
  text: msg({ body: 'Please check <@u2>' }),
  empty: msg(),
};

test('every message kind is recognised and has words: no blank notification', () => {
  for (const kind of MESSAGE_KINDS) {
    const m = SAMPLES[kind];
    assert.ok(m, `a sample for ${kind}`);
    assert.equal(messageKind(m), kind, `kind of the ${kind} sample`);
    const s = summarize(m, ctx);
    assert.ok(s.body.trim().length > 0, `${kind}: body`);
    assert.ok(s.short.trim().length > 0, `${kind}: short`);
  }
  assert.equal(summarize(SAMPLES.empty, ctx).body, FALLBACK_BODY);
});

test('a shared file says its name, type and size (the reported blank toast)', () => {
  const s = summarize(SAMPLES.file, ctx);
  assert.equal(s.body, 'Shared a file: Local Element Forces.xlsx · Excel workbook · 56 KB');
  assert.equal(s.short, 'shared Local Element Forces.xlsx');
  assert.equal(summarize(msg({ ...SAMPLES.file, body: 'Rev B forces' }), ctx).body, 'Rev B forces\nAttached: Local Element Forces.xlsx · Excel workbook · 56 KB');
  assert.equal(summarize(SAMPLES.files, ctx).body, 'Shared 3 files: A.pdf, B.dwg and 1 more · 1.3 MB');
});

test('voice notes, recordings, pictures and Nib cards', () => {
  assert.equal(summarize(SAMPLES.voice, ctx).body, 'Voice note · 0:12');
  assert.equal(summarize(SAMPLES.video, ctx).body, 'Screen recording · 1:05');
  const pic = summarize(SAMPLES.image, ctx);
  assert.equal(pic.body, 'Sent a picture: site.jpg');
  assert.equal(pic.imageId, 'F1');
  assert.equal(summarize(SAMPLES.images, ctx).body, 'Sent 2 pictures');
  assert.equal(summarize(SAMPLES.nib, ctx).body, NIB_CARD_WORDS.leave, 'a card without text');
  assert.equal(summarize(msg({ nib: { kind: 'leave', ref: 'r' }, body: 'Asha is on leave Friday.' }), ctx).body, 'Asha is on leave Friday.', 'its own text first');
  assert.equal(summarize(SAMPLES.sticker, ctx).body, 'Sent a sticker');
  assert.equal(summarize(SAMPLES.locked, ctx).body.includes('encrypted'), true);
  assert.equal(summarize(SAMPLES.text, ctx).body, 'Please check @u2');
});

test('file type labels', () => {
  assert.equal(fileTypeLabel({ name: 'x.PDF', mime: '' }), 'PDF document');
  assert.equal(fileTypeLabel({ name: 'iso.i01', mime: 'application/octet-stream' }), 'I01 file');
  assert.equal(fileTypeLabel({ name: 'noext', mime: 'application/octet-stream' }), 'File');
  assert.equal(fileTypeLabel({ name: 'shot', mime: 'image/png' }), 'Picture');
});

test('titles say who and where', () => {
  assert.equal(notifyTitle({ who: 'parthiban.M', where: '' }), 'parthiban.M');
  assert.equal(notifyTitle({ who: 'parthiban.M', where: 'Piping FST Iso Extraction' }), 'parthiban.M in Piping FST Iso Extraction');
  assert.equal(notifyTitle({ who: 'parthiban.M', where: 'Office', mentioned: true }), 'parthiban.M mentioned you in Office');
  assert.equal(notifyTitle({ who: 'parthiban.M', where: '', group: true, sideTrack: true }), 'parthiban.M replied in a side-track in a group');
  assert.equal(notifyTitle({ who: 'parthiban.M', where: '', count: 3 }), 'parthiban.M · 3 new');
});

test('a guest (not in the directory) takes the same path: a name of some kind, and words', () => {
  const guestCtx = { ...ctx, nameOf: (id: string) => ({ g1: 'Anita Rao (guest)' } as Record<string, string>)[id] ?? 'Someone' };
  const said = summarize(msg({ authorId: 'g1', body: 'Drawings attached', files: [file('GA.pdf', 'application/pdf', 2_400_000)] }), guestCtx);
  assert.equal(said.body, 'Drawings attached\nAttached: GA.pdf · PDF document · 2.4 MB');
  assert.equal(notifyTitle({ who: guestCtx.nameOf('g1'), where: 'P-12 Piping' }), 'Anita Rao (guest) in P-12 Piping');
  // a guest the directory has not caught up with yet
  assert.equal(notifyTitle({ who: guestCtx.nameOf('g9'), where: 'P-12 Piping', mentioned: true }), 'Someone mentioned you in P-12 Piping');
  assert.equal(summarize(msg({ authorId: 'g9', system: { kind: 'joined', users: ['g9'] } }), guestCtx).body, 'Someone joined');
});
