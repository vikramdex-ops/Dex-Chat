// Meeting transcripts: lines heard on the PCs kept with the occurrence, speakers named by device,
// action points said aloud offered to the host, the minutes in the recap, the office's switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalEvent, MeetRecap, MeetingInfo, RoomInfo, SpokenSuggestion } from '@dex/core';
import { cleanups, me, nextEvent, office } from './office.ts';

test.after(async () => { for (const c of cleanups.splice(0)) await c(); });

const HOUR = 3600_000;

test('a meeting written down: lines by speaker, a heard action point, minutes in the recap, search, and the office switch', async () => {
  const { owner, priya, ravi } = await office();
  const start = Date.now() + 10 * 60_000;
  const ev = await priya.request('cal.create', { title: 'Utilities review', startAt: start, endAt: start + HOUR, attendees: [me(ravi)], online: true }) as CalEvent;
  const m = await priya.request('meet.event', { eventId: ev.id }) as MeetingInfo;
  const room = (await priya.request('meet.join', { id: m.id }) as { room: RoomInfo }).room;
  await ravi.request('meet.join', { id: m.id });
  assert.equal(room.transcribe, true, 'a meeting is written down when the office allows it');

  // Priya's PC writes; Ravi's does not (no model): Priya's PC is the scribe for his voice
  await priya.request('room.media', { roomId: room.id, muted: false, camera: false, screen: false, stt: true });
  const live = (await priya.request('room.list') as RoomInfo[]).find((r) => r.id === room.id)!;
  assert.equal(live.participants.find((p) => p.userId === me(priya))?.stt, true);
  const raviDevice = live.participants.find((p) => p.userId === me(ravi))!.deviceId;

  const t0 = Date.now() - 60_000;
  const heard = nextEvent<SpokenSuggestion>(priya, 'meet.suggestion');
  const r1 = await priya.request('room.heard', { roomId: room.id, lines: [
    { at: t0, endAt: t0 + 4000, text: "Good morning everyone. Let's start with the cooling water header." },
    { at: t0 + 5000, endAt: t0 + 9000, text: 'The hydraulic check showed the header is undersized for the new pumps.' },
    { deviceId: raviDevice, at: t0 + 10_000, endAt: t0 + 14_000, text: 'I think we should go from 8 inch to 10 inch schedule 40 on the header.' },
    { at: t0 + 15_000, endAt: t0 + 18_000, text: 'Agreed, so we agreed to change the cooling water header to 10 inch schedule 40.' },
    { at: t0 + 19_000, endAt: t0 + 23_000, text: 'Ravi, can you update the isometrics for the header by Friday?' },
    { deviceId: 'no-such-device', at: t0 + 24_000, endAt: t0 + 25_000, text: 'Nobody in the Room said this.' },
    { at: t0 + 26_000, endAt: t0 + 26_500, text: '   ' },
  ] });
  assert.equal(r1.saved, 5, 'lines from a device not in the Room, and empty lines, are not kept');
  const s = await heard;
  assert.equal(s.ownerId, me(ravi));
  assert.match(s.task, /update the isometrics/i);
  assert.ok(s.due, 'the due date is read from the words');

  const page = await ravi.request('meet.transcript', { occurrenceId: room.occurrenceId! });
  assert.equal(page.total, 5);
  assert.equal(page.lines[2].userId, me(ravi), 'the scribe\'s line is named for the device whose voice it was');
  assert.equal(page.lines[0].userId, me(priya));
  const found = await ravi.request('meet.transcript', { occurrenceId: room.occurrenceId!, q: 'hydraulic' });
  assert.equal(found.total, 1);

  // the recap: the transcript, the minutes and the suggestion waiting
  await priya.request('room.end', { roomId: room.id });
  const recap = await ravi.request('meet.recap', { occurrenceId: room.occurrenceId! }) as MeetRecap;
  assert.equal(recap.transcript?.total, 5);
  assert.ok(recap.minutes && !recap.minutes.empty);
  assert.ok(recap.minutes.decisions.some((d) => /10 inch/.test(d.text)), JSON.stringify(recap.minutes.decisions));
  assert.ok(recap.minutes.actions.some((a) => a.owner === 'Ravi'), JSON.stringify(recap.minutes.actions));
  assert.equal(recap.suggestions?.length, 1);

  // lines after the meeting ended are not kept
  await assert.rejects(priya.request('room.heard', { roomId: room.id, lines: [{ at: Date.now(), endAt: Date.now(), text: 'late' }] }));

  // a member dismisses it; the others hear it went
  const gone = nextEvent<SpokenSuggestion>(priya, 'meet.suggestionAnswered');
  const ans = await ravi.request('meet.suggestion.answer', { id: s.id, state: 'dismissed' });
  assert.equal(ans.state, 'dismissed');
  assert.equal((await gone).id, s.id);
  assert.equal((await ravi.request('meet.suggestions', { occurrenceId: room.occurrenceId! })).suggestions.length, 0);

  // the office turns it off: the next meeting is not written down
  await owner.request('admin.policy.set', { allowTranscription: false, vocabulary: ['FST/P12513', ' Meera ', 'x'] });
  const pol = await priya.request('speech.vocabulary', {});
  assert.deepEqual(pol.words, ['FST/P12513', 'Meera']);
  const ev2 = await priya.request('cal.create', { title: 'Second review', startAt: start + 2 * HOUR, endAt: start + 3 * HOUR, attendees: [me(ravi)], online: true }) as CalEvent;
  const m2 = await priya.request('meet.event', { eventId: ev2.id }) as MeetingInfo;
  const room2 = (await priya.request('meet.join', { id: m2.id }) as { room: RoomInfo }).room;
  assert.ok(!room2.transcribe);
  const r2 = await priya.request('room.heard', { roomId: room2.id, lines: [{ at: Date.now(), endAt: Date.now(), text: 'Not kept.' }] });
  assert.equal(r2.saved, 0);
});

test('two people in one cabin: the same words at the same moment are kept once, the fuller line', async () => {
  const { priya, ravi } = await office();
  const start = Date.now() + 10 * 60_000;
  const ev = await priya.request('cal.create', { title: 'Cabin', startAt: start, endAt: start + HOUR, attendees: [me(ravi)], online: true }) as CalEvent;
  const m = await priya.request('meet.event', { eventId: ev.id }) as MeetingInfo;
  const room = (await priya.request('meet.join', { id: m.id }) as { room: RoomInfo }).room;
  await ravi.request('meet.join', { id: m.id });
  await priya.request('room.media', { roomId: room.id, muted: false, camera: false, screen: false, stt: true });
  await ravi.request('room.media', { roomId: room.id, muted: false, camera: false, screen: false, stt: true });
  const t = Date.now() - 30_000;
  // Ravi's PC hears Priya faintly at the same moment: a shorter copy of her words
  await ravi.request('room.heard', { roomId: room.id, lines: [{ at: t + 300, endAt: t + 4200, text: 'the hydraulic check showed the header is undersized' }] });
  await priya.request('room.heard', { roomId: room.id, lines: [{ at: t, endAt: t + 4000, text: 'The hydraulic check showed the header is undersized for the new pumps.' }] });
  // a reply that repeats her words, after them, is its own line
  await ravi.request('room.heard', { roomId: room.id, lines: [{ at: t + 6000, endAt: t + 8000, text: 'Yes the header is undersized for the new pumps.' }] });
  const lines = (await priya.request('meet.transcript', { occurrenceId: room.occurrenceId! })).lines;
  assert.deepEqual(lines.map((l) => l.userId), [me(priya), me(ravi)], JSON.stringify(lines.map((l) => [l.name, l.text])));
  assert.match(lines[0].text, /new pumps/);
});

test('captions: only a device that turned them on gets the lines as they are written', async () => {
  const { priya, ravi } = await office();
  const start = Date.now() + 10 * 60_000;
  const ev = await priya.request('cal.create', { title: 'Captions', startAt: start, endAt: start + HOUR, attendees: [me(ravi)], online: true }) as CalEvent;
  const m = await priya.request('meet.event', { eventId: ev.id }) as MeetingInfo;
  const room = (await priya.request('meet.join', { id: m.id }) as { room: RoomInfo }).room;
  await ravi.request('meet.join', { id: m.id });
  await ravi.request('room.captions', { roomId: room.id, on: true });
  let priyaGot = 0;
  priya.on('event', (name: string) => { if (name === 'room.caption') priyaGot++; });
  const got = nextEvent<{ roomId: string; line: { text: string; name: string } }>(ravi, 'room.caption');
  await priya.request('room.heard', { roomId: room.id, lines: [{ at: Date.now() - 4000, endAt: Date.now(), text: 'The header is undersized for the new pumps.' }] });
  const c = await got;
  assert.equal(c.line.text, 'The header is undersized for the new pumps.');
  assert.equal(c.roomId, room.id);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(priyaGot, 0, 'captions off: nothing arrives');
  await ravi.request('room.captions', { roomId: room.id, on: false });
});

test('a short action point heard twice is suggested once', async () => {
  const { priya, ravi } = await office();
  const start = Date.now() + 10 * 60_000;
  const ev = await priya.request('cal.create', { title: 'Twice', startAt: start, endAt: start + HOUR, attendees: [me(ravi)], online: true }) as CalEvent;
  const m = await priya.request('meet.event', { eventId: ev.id }) as MeetingInfo;
  const room = (await priya.request('meet.join', { id: m.id }) as { room: RoomInfo }).room;
  await ravi.request('meet.join', { id: m.id });
  await ravi.request('room.media', { roomId: room.id, muted: false, camera: false, screen: false, stt: true });
  const t = Date.now() - 30_000;
  await ravi.request('room.heard', { roomId: room.id, lines: [{ at: t, endAt: t + 2000, text: 'I am going to get up tomorrow.' }] });
  await ravi.request('room.heard', { roomId: room.id, lines: [{ at: t + 9000, endAt: t + 11000, text: 'I am going to get up tomorrow.' }] });
  const { suggestions } = await priya.request('meet.suggestions', { occurrenceId: room.occurrenceId! });
  assert.equal(suggestions.length, 1, JSON.stringify(suggestions.map((s) => s.task)));
});
