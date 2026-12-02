// Meetings written down, end to end, in the real app: Priya and Ravi each speak through a fake
// microphone playing a recorded voice (TRANSCRIPT_PRIYA / TRANSCRIPT_RAVI, 16-bit WAV, looped).
// Each PC loads the speech model that ships with the app, writes its own person's words and sends
// them to the hub. Priya, the host, gets a card for the action point she said aloud and logs it.
// The meeting ends: the recap has the minutes and the transcript. Also: Preferences ▸ Speech,
// dictation in the Dock. Screenshots in out/transcript.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, sleep, OUT } from './harness.mts';
import type { CalEvent, MeetingInfo, MeetRecap, TranscriptLine } from '../../../packages/core/src/index.ts';

const SHOTS = path.join(OUT, 'transcript');
fs.mkdirSync(SHOTS, { recursive: true });
const PRIYA = process.env.TRANSCRIPT_PRIYA ?? 'C:/Temp/dex-stt/priya.wav';
const RAVI = process.env.TRANSCRIPT_RAVI ?? 'C:/Temp/dex-stt/ravi.wav';
for (const f of [PRIYA, RAVI]) assert.ok(fs.existsSync(f), `voice file missing: ${f}`);

const { hub, owner } = await startOffice('transcript');
const a = await launch('priya', 'Priya Raman', { width: 1440, height: 900, audio: PRIYA });
const b = await launch('ravi', 'Ravi Kumar', { width: 1280, height: 800, audio: RAVI });
const req = (p: any, op: string, data: unknown) => p.evaluate(([o, d]: [string, unknown]) => (window as any).dex.request(o, d), [op, data]);
const shot = (p: any, name: string) => p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const joinById = async (p: any, id: string) => {
  await p.locator('.lens-bar .lens', { hasText: 'Meet' }).click();
  await p.getByLabel('Meeting ID or link').fill(id);
  await p.locator('.meet-join').getByRole('button', { name: 'Join' }).click();
  await p.getByRole('button', { name: 'Leave Room' }).waitFor({ timeout: 25000 });
};

try {
  for (const p of [a.page, b.page]) { await p.reload(); await p.locator('.frame').waitFor(); }
  const ravi = hub.store.activeUsers().find((u) => /ravi/.test(u.account))!;
  await owner.request('admin.policy.set', { vocabulary: ['Ravi', 'isometrics'] });

  // ------------------------------------------------------------ Preferences ▸ Speech
  await a.page.keyboard.press('Control+,');
  await a.page.locator('section', { hasText: 'Speech model' }).first().waitFor({ timeout: 15000 });
  await a.page.locator('section', { hasText: 'Speech model' }).first().scrollIntoViewIfNeeded();
  await shot(a.page, '01-preferences-speech');
  await a.page.locator('section', { hasText: 'Speech model' }).getByRole('button', { name: /Moonshine Base/ }).click();
  await a.page.locator('.speech-models').waitFor();
  await shot(a.page, '02-model-chooser');
  await a.page.getByRole('button', { name: /more models/ }).click();
  await sleep(300);
  await shot(a.page, '03-model-chooser-all');
  await a.page.keyboard.press('Escape');
  await a.page.keyboard.press('Escape');

  // ------------------------------------------------------------ the meeting
  const start = Date.now() + 5 * 60_000;
  const ev = await req(a.page, 'cal.create', { title: 'Utilities review', startAt: start, endAt: start + 3600_000, attendees: [ravi.id], online: true }) as CalEvent;
  const m = await req(a.page, 'meet.event', { eventId: ev.id }) as MeetingInfo;
  await joinById(a.page, m.id);
  await joinById(b.page, m.id);
  const room = (await req(a.page, 'room.list', {}) as Array<{ id: string; occurrenceId?: string; transcribe?: boolean; participants: Array<{ userId: string; stt?: boolean }> }>).find((r) => r.occurrenceId)!;
  assert.equal(room.transcribe, true, 'the meeting is written down');
  // both PCs say their model is ready
  for (let i = 0; i < 120; i++) {
    const r = (await req(a.page, 'room.list', {}) as typeof room[]).find((x) => x.id === room.id)!;
    if (r.participants.filter((p) => p.stt).length === 2) break;
    await sleep(500);
  }
  const ready = (await req(a.page, 'room.list', {}) as typeof room[]).find((x) => x.id === room.id)!;
  assert.equal(ready.participants.filter((p) => p.stt).length, 2, 'both desktop apps write their own voice');

  // the voices play; lines arrive at the hub
  let lines: TranscriptLine[] = [];
  for (let i = 0; i < 180; i++) {
    lines = (await req(a.page, 'meet.transcript', { occurrenceId: room.occurrenceId })).lines;
    const who = new Set(lines.map((l) => l.name));
    if (who.size >= 2 && lines.some((l) => /isometric/i.test(l.text)) && lines.some((l) => /schedule/i.test(l.text))) break;
    await sleep(1000);
  }
  console.log('TRANSCRIPT', JSON.stringify(lines.map((l) => `${l.name}: ${l.text}`), null, 1));
  assert.ok(lines.some((l) => l.name === 'Priya Raman' && /header|isometric/i.test(l.text)), 'Priya\'s words, as Priya');
  assert.ok(lines.some((l) => l.name === 'Ravi Kumar' && /schedule/i.test(l.text)), 'Ravi\'s words, as Ravi');

  // captions, only on Ravi's PC: the lines as they are written, and the chapters so far
  await b.page.getByRole('button', { name: /^Captions/ }).click();
  await b.page.locator('.cc-line').first().waitFor({ timeout: 60000 });
  await shot(b.page, '04a-captions');
  await b.page.getByRole('button', { name: 'CHAPTERS' }).click();
  await b.page.locator('.cc-chapters').waitFor();
  await sleep(1500);
  await shot(b.page, '04b-chapters');
  assert.equal(await a.page.locator('.cc-line').count(), 0, 'Priya did not turn captions on: nothing changes for her');

  // the host gets the action point she said aloud, and logs it
  const card = a.page.locator('.heard-live .heard-card').first();
  await card.waitFor({ timeout: 30000 });
  assert.match(await card.innerText(), /isometric/i);
  await shot(a.page, '04-heard-on-stage');
  await card.getByRole('button', { name: 'Log' }).click();
  await a.page.locator('.toast', { hasText: /AP-01 logged/ }).waitFor({ timeout: 15000 });
  await sleep(4000);

  // ------------------------------------------------------------ the end: the recap
  await a.page.getByRole('button', { name: 'End for everyone' }).click();
  await a.page.locator('.confirm-actions').getByRole('button', { name: 'End for everyone' }).click();
  await a.page.getByRole('button', { name: 'Leave Room' }).waitFor({ state: 'detached', timeout: 15000 });
  const recap = await req(a.page, 'meet.recap', { occurrenceId: room.occurrenceId }) as MeetRecap;
  assert.ok(recap.minutes && !recap.minutes.empty, 'minutes were written');
  assert.ok(recap.actions.some((x) => /isometric/i.test(x.text) && x.source === 'speech'), 'the heard point is in the register');
  console.log('MINUTES', JSON.stringify(recap.minutes, (k, v) => (k === 'at' || k === 'from' || k === 'to' ? undefined : v), 1));
  await a.page.locator('.lens-bar .lens', { hasText: 'Spaces' }).click();
  await a.page.locator('.sb-row', { hasText: 'Utilities review' }).first().click({ timeout: 15000 });
  const rc = a.page.locator('.recap-card').last();
  await rc.waitFor({ timeout: 20000 });
  await rc.getByRole('button', { name: 'Open the recap' }).click();
  const sheet = a.page.locator('.recap-sheet');
  await sheet.locator('.recap-minutes').waitFor({ timeout: 15000 });
  await shot(a.page, '05-recap-minutes');
  await sheet.locator('.recap-transcript summary').click();
  await sheet.locator('.recap-transcript').scrollIntoViewIfNeeded();
  await sleep(300);
  await shot(a.page, '06-recap-transcript');
  await a.page.keyboard.press('Escape');

  // ------------------------------------------------------------ dictation in the Dock (Ravi's mic keeps playing his voice)
  const dict = b.page.locator('.dock .dictate');
  await b.page.locator('.lens-bar .lens', { hasText: 'Spaces' }).click();
  await b.page.locator('.sb-row', { hasText: 'Utilities review' }).first().click({ timeout: 15000 });
  await dict.click();
  const box = b.page.locator('.dock textarea').first();
  for (let i = 0; i < 60 && !(await box.inputValue()).trim(); i++) await sleep(500);
  await shot(b.page, '07-dictation');
  await dict.click();
  assert.ok((await box.inputValue()).trim().length > 5, 'dictation typed words into the Dock');
  console.log('DICTATED', await box.inputValue());
  console.log('TRANSCRIPT E2E PASSED');
} finally {
  await a.app.close().catch(() => {});
  await b.app.close().catch(() => {});
  await hub.stop?.();
}
process.exit(0);
