// A Direct call that becomes a meeting written down, end to end, in the real app. Priya and Ravi
// each speak through a fake microphone playing a recorded voice (TRANSCRIPT_PRIYA / TRANSCRIPT_RAVI,
// 16-bit WAV, looped) from the moment they are in the call. In their Direct call nothing is written:
// the stage says NOT WRITTEN DOWN and the hub has no line. Priya chooses "Write it down"; Ravi is
// asked and agrees; both are told, the tag changes, the meeting ID appears. Priya rings Meera, who
// comes in with that meeting ID. The meeting ends: the recap has three people in attendance and
// transcript lines only from after the switch. Screenshots in out/writedown.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, sleep, OUT } from './harness.mts';
import type { Conversation, MeetRecap, RoomInfo, TranscriptLine } from '../../../packages/core/src/index.ts';

const SHOTS = path.join(OUT, 'writedown');
fs.mkdirSync(SHOTS, { recursive: true });
const PRIYA = process.env.TRANSCRIPT_PRIYA ?? 'C:/Temp/dex-stt/priya.wav';
const RAVI = process.env.TRANSCRIPT_RAVI ?? 'C:/Temp/dex-stt/ravi.wav';
for (const f of [PRIYA, RAVI]) assert.ok(fs.existsSync(f), `voice file missing: ${f}`);

const { hub } = await startOffice('writedown');
const a = await launch('priya', 'Priya Raman', { width: 1440, height: 900, audio: PRIYA });
const b = await launch('ravi', 'Ravi Kumar', { width: 1280, height: 800, audio: RAVI });
const c = await launch('meera', 'Meera Nair', { width: 1280, height: 800 });
const req = (p: any, op: string, data: unknown) => p.evaluate(([o, d]: [string, unknown]) => (window as any).dex.request(o, d), [op, data]);
const shot = (p: any, name: string) => p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const written = () => (hub.store.db.prepare('SELECT COUNT(*) AS n FROM meet_transcript').get() as { n: number }).n;
const theRoom = async (p: any) => (await req(p, 'room.list', {}) as RoomInfo[])[0];

try {
  const id = (name: RegExp) => hub.store.activeUsers().find((u) => name.test(u.account))!.id;
  const dm = await req(a.page, 'conv.create', { kind: 'direct', members: [id(/ravi/)] }) as Conversation;
  for (const p of [a.page, b.page, c.page]) { await p.reload(); await p.locator('.frame').waitFor(); }

  // ------------------------------------------------------------ the Direct call: not written down
  await a.page.getByRole('button', { name: /^Direct/ }).first().click();
  await a.page.locator('.sb-row', { hasText: 'Ravi Kumar' }).first().click({ timeout: 15000 });
  await a.page.getByTitle('Open a Room with voice').click();
  await b.page.locator('.room-banner').getByRole('button', { name: 'Join with voice' }).click({ timeout: 20000 });
  for (const p of [a.page, b.page]) await p.getByRole('button', { name: 'Leave Room' }).waitFor({ timeout: 25000 });
  const direct = await theRoom(a.page);
  assert.equal(direct.convId, dm.id);
  assert.ok(!direct.transcribe, 'a Direct call is not written down');
  for (const p of [a.page, b.page]) assert.equal(await p.locator('.written-tag').innerText(), 'NOT WRITTEN DOWN');
  const idBefore = (await a.page.locator('.tb-id').innerText()).trim();
  // both voices play for a while: nothing reaches the hub
  await sleep(20_000);
  assert.equal(written(), 0, 'nothing said in the Direct call is written');
  await shot(a.page, '01-direct-not-written');

  // ------------------------------------------------------------ Priya asks; Ravi is asked and agrees
  await a.page.getByRole('button', { name: 'Write it down' }).click();
  const ask = b.page.locator('.room-write-ask');
  await ask.waitFor({ timeout: 15000 });
  assert.match(await ask.innerText(), /Priya Raman asks to make this a meeting that is written down/);
  await shot(b.page, '02-ravi-is-asked');
  await shot(a.page, '03-priya-waits');
  assert.equal(await a.page.locator('.written-tag').innerText(), 'NOT WRITTEN DOWN', 'asking changes nothing');
  await sleep(3000);
  assert.equal(written(), 0, 'nothing is written while the ask waits');
  await ask.getByRole('button', { name: 'Agree' }).click();

  // everyone sees it: the notice, the tag, the kind, the meeting ID
  for (const p of [a.page, b.page]) {
    await p.locator('.toast', { hasText: 'This call is now a meeting' }).waitFor({ timeout: 15000 });
    assert.notEqual((await p.locator('.tb-id').innerText()).trim(), idBefore, 'the meeting has its own ID');
    assert.notEqual(await p.locator('.written-tag').innerText(), 'NOT WRITTEN DOWN');
    assert.equal(await p.locator('.tb-kind').first().innerText(), 'INSTANT');
    assert.equal(await p.locator('.room-write-ask').count(), 0);
  }
  await shot(b.page, '04-now-a-meeting');
  const room = await theRoom(a.page);
  assert.equal(room.id, direct.id, 'the same Room: nobody was cut off');
  assert.equal(room.transcribe, true);
  assert.ok(room.writtenFrom && room.occurrenceId && room.meetingId);
  const from = room.writtenFrom!;
  assert.equal(await a.page.getByRole('button', { name: 'Write it down' }).count(), 0, 'nothing more to ask');

  // both PCs load the speech model now, and lines arrive
  let lines: TranscriptLine[] = [];
  for (let i = 0; i < 240; i++) {
    lines = (await req(a.page, 'meet.transcript', { occurrenceId: room.occurrenceId })).lines;
    if (new Set(lines.map((l) => l.name)).size >= 2) break;
    await sleep(1000);
  }
  assert.ok(lines.some((l) => l.name === 'Priya Raman') && lines.some((l) => l.name === 'Ravi Kumar'), 'both voices are written once it is a meeting');
  await a.page.locator('.written-tag', { hasText: 'WRITING' }).waitFor({ timeout: 30000 });
  await shot(a.page, '05-writing');

  // ------------------------------------------------------------ a third person: rung by Priya, in by the meeting's ID
  const idText = (await a.page.locator('.tb-id').innerText()).trim();
  assert.match(idText, /^ID \d{3}-\d{3}-\d{3}$/);
  await a.page.getByRole('button', { name: 'Ring someone' }).click();
  await a.page.getByLabel('Find someone to ring in').fill('meera');
  await a.page.locator('.add-people').getByRole('menuitem', { name: /Meera Nair/ }).click();
  await c.page.locator('.room-banner').waitFor({ timeout: 20000 });
  await c.page.locator('.lens-bar .lens', { hasText: 'Meet' }).click();
  await c.page.getByLabel('Meeting ID or link').fill(idText.replace(/\D/g, ''));
  await c.page.locator('.meet-join').getByRole('button', { name: 'Join' }).click();
  await c.page.getByRole('button', { name: 'Leave Room' }).waitFor({ timeout: 25000 });
  for (let i = 0; i < 40 && (await theRoom(a.page)).participants.length < 3; i++) await sleep(250);
  assert.equal((await theRoom(a.page)).participants.length, 3);
  assert.notEqual(await c.page.locator('.written-tag').innerText(), 'NOT WRITTEN DOWN');
  await sleep(8000);
  await shot(c.page, '06-meera-in-the-meeting');

  // ------------------------------------------------------------ the recap: three people, lines only from after the switch
  await a.page.getByRole('button', { name: 'End for everyone' }).click();
  await a.page.locator('.confirm-actions').getByRole('button', { name: 'End for everyone' }).click();
  await a.page.getByRole('button', { name: 'Leave Room' }).waitFor({ state: 'detached', timeout: 15000 });
  const recap = await req(c.page, 'meet.recap', { occurrenceId: room.occurrenceId }) as MeetRecap;
  assert.deepEqual(recap.attendance.map((p) => p.userId).sort(), [id(/priya/), id(/ravi/), id(/meera/)].sort(), 'attendance for three');
  const all = hub.store.db.prepare('SELECT occ_id, at, name, text FROM meet_transcript ORDER BY at').all() as Array<{ occ_id: string; at: number; name: string; text: string }>;
  console.log('TRANSCRIPT', JSON.stringify(all.map((l) => `+${Math.round((l.at - from) / 1000)}s ${l.name}: ${l.text}`), null, 1));
  assert.ok(all.length > 0 && recap.transcript!.total === all.length, 'the recap has the transcript');
  assert.ok(all.every((l) => l.occ_id === room.occurrenceId), 'every line belongs to the meeting, none to the Direct call');
  assert.ok(all.every((l) => l.at >= from), 'every line is from after the switch');
  assert.ok(recap.transcript!.lines.every((l) => l.at >= from));
  assert.equal(recap.occurrence.startedAt, from, 'the meeting starts at the switch');
  assert.ok(recap.minutes && !recap.minutes.empty, 'minutes were written');
  assert.equal((await req(a.page, 'meet.transcript', { occurrenceId: direct.occurrenceId })).total, 0, 'the Direct call has no transcript');

  // the recap card is in the meeting's Space, for Meera too
  await c.page.locator('.lens-bar .lens', { hasText: 'Spaces' }).click();
  await c.page.locator('.sb-row', { hasText: idText.replace('ID ', '') }).first().click({ timeout: 15000 });
  const rc = c.page.locator('.recap-card').last();
  await rc.waitFor({ timeout: 20000 });
  await rc.getByRole('button', { name: 'Open the recap' }).click();
  await c.page.locator('.recap-sheet .recap-minutes').waitFor({ timeout: 15000 });
  await shot(c.page, '07-recap');
  console.log('WRITEDOWN E2E PASSED');
} finally {
  for (const x of [a, b, c]) await x.app.close().catch(() => {});
  await hub.stop?.();
}
process.exit(0);
