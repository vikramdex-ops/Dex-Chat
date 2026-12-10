// The installed app, not the built one: two copies of the packaged program (DEX_E2E_EXE, each its
// own profile, both the Windows account on another device) hold a meeting with recorded voices on
// fake microphones (MEETING_A / MEETING_B, 16-bit WAV). The speech model that ships in the package
// must load and write lines; captions, chapters, the heard action point and the minutes follow.
// This is the check the built-app scripts cannot make: what the package leaves out only fails here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, sleep, OUT } from './harness.mts';
import type { MeetingInfo, MeetRecap, TranscriptLine } from '../../../packages/core/src/index.ts';

assert.ok(process.env.DEX_E2E_EXE && fs.existsSync(process.env.DEX_E2E_EXE), 'set DEX_E2E_EXE to the packaged program');
assert.equal(process.env.POL1_ISOLATED, '1', 'run with --isolated: a packaged app must not ask the real office hub for access');
const SHOTS = path.join(OUT, 'packaged-meeting');
fs.mkdirSync(SHOTS, { recursive: true });
const A = process.env.MEETING_A ?? 'C:/Temp/dex-stt/real/speaker-a.wav';
const B = process.env.MEETING_B ?? 'C:/Temp/dex-stt/real/speaker-b.wav';
for (const f of [A, B]) assert.ok(fs.existsSync(f), `voice file missing: ${f}`);

// the office language model, for real: llama-server (DEX_LLAMA_SERVER) and the model files (DEX_E2E_MODELS, linked into the hub's folder)
const MODELS = process.env.DEX_E2E_MODELS ?? '';
const { hub, dir, owner } = await startOffice('packaged-meeting');
if (MODELS) {
  fs.mkdirSync(path.join(dir, 'models'), { recursive: true });
  for (const f of fs.readdirSync(MODELS).filter((x) => x.endsWith('.gguf'))) { fs.linkSync(path.join(MODELS, f), path.join(dir, 'models', f)); fs.writeFileSync(path.join(dir, 'models', `${f}.ok`), 'e2e'); }
}
const a = await launch('a', 'A', { width: 1440, height: 900, audio: A });
const b = await launch('b', 'B', { width: 1280, height: 800, audio: B });
const req = (p: any, op: string, data: unknown) => p.evaluate(([o, d]: [string, unknown]) => (window as any).dex.request(o, d), [op, data]);
const shot = (p: any, name: string) => p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const logOf = (ud: string) => { try { return fs.readFileSync(path.join(ud, 'logs', 'connect.log'), 'utf-8'); } catch { return ''; } };

try {
  const m = await req(a.page, 'meet.create', { title: 'Unit two piping review' }) as MeetingInfo;
  for (const p of [a.page, b.page]) {
    await p.locator('.lens-bar .lens', { hasText: 'Meet' }).click();
    await p.getByLabel('Meeting ID or link').fill(m.id);
    await p.locator('.meet-join').getByRole('button', { name: 'Join' }).click();
    await p.getByRole('button', { name: 'Leave Room' }).waitFor({ timeout: 25000 });
  }
  type R = { id: string; occurrenceId?: string; transcribe?: boolean; participants: Array<{ userId: string; stt?: boolean }> };
  const room = (await req(a.page, 'room.list', {}) as R[]).find((r) => r.occurrenceId)!;
  assert.equal(room.transcribe, true, 'the meeting is written down');
  let ready = room;
  for (let i = 0; i < 120 && ready.participants.filter((p) => p.stt).length < 2; i++) { await sleep(500); ready = (await req(a.page, 'room.list', {}) as R[]).find((x) => x.id === room.id)!; }
  assert.equal(ready.participants.filter((p) => p.stt).length, 2, `both packaged apps loaded the speech model\n${logOf(a.userData).split('\n').filter((l) => /speech/.test(l)).join('\n')}`);

  // the stage says so on both PCs
  for (const p of [a.page, b.page]) { await p.locator('.written-tag.writing').waitFor({ timeout: 15000 }); await p.locator('.scribe.writing').waitFor({ timeout: 5000 }); }
  await b.page.getByRole('button', { name: /^Captions/ }).click();
  let lines: TranscriptLine[] = [];
  for (let i = 0; i < 150; i++) {
    lines = (await req(a.page, 'meet.transcript', { occurrenceId: room.occurrenceId })).lines;
    if (lines.some((l) => /line list/i.test(l.text))) break;
    await sleep(1000);
    if (i === 40) await shot(b.page, '01-captions');
  }
  console.log('TRANSCRIPT', JSON.stringify(lines.map((l) => `${l.name}: ${l.text}`), null, 1));
  assert.ok(lines.length >= 6, 'the conversation was written down');
  // the scribe dock: lines counted, and opened it says which models do the work
  await a.page.locator('.scribe-pill').click();
  const panel = a.page.locator('.scribe-panel');
  await panel.waitFor();
  assert.match(await panel.innerText(), /Moonshine Base/);
  if (MODELS) assert.match(await panel.innerText(), /office language model is ready/);
  assert.ok(Number(await a.page.locator('.scribe-n').innerText()) > 0, 'the dock counts the lines this PC wrote');
  await shot(a.page, '02a-scribe');
  await a.page.locator('.scribe-pill').click();
  await b.page.getByRole('button', { name: 'CHAPTERS' }).click();
  await b.page.locator('.cc-chapters li').first().waitFor({ timeout: 30000 });
  await shot(b.page, '02-chapters');
  const cards = a.page.locator('.heard-live .heard-card');
  await cards.first().waitFor({ timeout: 30000 });
  await shot(a.page, '03-heard');
  console.log('HEARD', JSON.stringify(await cards.allInnerTexts()));

  await a.page.getByRole('button', { name: 'End for everyone' }).click();
  await a.page.locator('.confirm-actions').getByRole('button', { name: 'End for everyone' }).click();
  await a.page.getByRole('button', { name: 'Leave Room' }).waitFor({ state: 'detached', timeout: 15000 });
  if (MODELS) await a.page.locator('.toast', { hasText: /office model is writing the minutes/ }).waitFor({ timeout: 30000 });
  let recap = await req(a.page, 'meet.recap', { occurrenceId: room.occurrenceId }) as MeetRecap;
  for (let i = 0; i < 600 && ['queued', 'running'].includes(recap.aiState ?? ''); i++) { await sleep(2000); recap = await req(a.page, 'meet.recap', { occurrenceId: room.occurrenceId }); }
  console.log('AI', recap.aiState, JSON.stringify(hub.store.db.prepare('SELECT state, model, error, lines FROM meet_ai_minutes').all()));
  if (MODELS) assert.equal(recap.aiState, 'done', 'the office model wrote the minutes');
  console.log('MINUTES', JSON.stringify(recap.minutes, (k, v) => (k === 'at' || k === 'from' || k === 'to' ? undefined : v), 1));
  assert.ok(recap.minutes && !recap.minutes.empty, 'minutes were written');
  // ------------------------------------------------------------ the recap on screen: the model's minutes, a decision heard and recorded
  await a.page.locator('.lens-bar .lens', { hasText: 'Spaces' }).click();
  await a.page.locator('.sb-row', { hasText: 'Unit two piping review' }).first().click({ timeout: 15000 });
  const rc = a.page.locator('.recap-card').last();
  await rc.waitFor({ timeout: 20000 });
  await rc.getByRole('button', { name: 'Open the recap' }).click();
  const sheet = a.page.locator('.recap-sheet');
  await sheet.locator('.recap-minutes').waitFor({ timeout: 15000 });
  if (MODELS) assert.match(await sheet.locator('.rm-ai').innerText(), /OFFICE MODEL/, 'the recap says the office model wrote the minutes');
  await shot(a.page, '03a-recap');
  const draft = sheet.locator('.dna-draft', { has: a.page.locator('.dna-statement', { hasText: /isometric/i }) }).first();
  await draft.waitFor({ timeout: 20000 });
  await draft.scrollIntoViewIfNeeded();
  console.log('DECISION DRAFTS', JSON.stringify(await sheet.locator('.dna-draft').allInnerTexts()));
  await draft.getByRole('button', { name: 'Record' }).click();
  await a.page.locator('.dna-record').getByRole('button', { name: 'Record it' }).click();
  await a.page.locator('.toast', { hasText: /DEC-\d{4}-001 recorded/ }).waitFor({ timeout: 15000 });
  await shot(a.page, '03b-decision-recorded');
  await a.page.keyboard.press('Escape');
  // Office memory: by the words, by meaning (other words, the embedding model), and a written answer (the language model)
  const byWords = await req(a.page, 'graph.ask', { q: 'as built isometrics lot 3' });
  console.log('MEMORY BY WORDS', JSON.stringify({ meetings: byWords.meetings.length, decisions: byWords.decisions.map((d: { ref: string; statement: string }) => `${d.ref} ${d.statement}`), canAnswer: byWords.canAnswer }));
  assert.ok(byWords.decisions.length >= 1 && byWords.meetings.length >= 1, 'Office memory has the meeting and its decision');
  const byMeaning = await req(a.page, 'graph.ask', { q: 'when do the final drawings of the third batch go out' });
  console.log('MEMORY BY MEANING', JSON.stringify({ meetings: byMeaning.meetings.length, decisions: byMeaning.decisions.length, messages: byMeaning.messages.length, canAnswer: byMeaning.canAnswer }));
  if (MODELS) {
    assert.ok(byWords.canAnswer, 'the office model may answer from Office memory');
    const ans = await req(a.page, 'graph.answer', { q: 'When are the as built isometrics for lot 3 issued?' });
    console.log('MEMORY ANSWER', JSON.stringify({ text: ans.text, points: ans.points, dropped: ans.dropped }));
    assert.match(JSON.stringify(ans), /monday/i, 'the answer says Monday');
  }

  // Control room says the model was used
  const ai = await owner.request('admin.ai.get', {}) as { last?: { state: string; title: string } | null };
  if (MODELS) assert.equal(ai.last?.state, 'done', 'Control room shows the last minutes the model wrote');

  // ------------------------------------------------------------ a PC whose speech runtime is missing says so, and recovers
  const ort = path.join(path.dirname(process.env.DEX_E2E_EXE!), 'resources', 'ort');
  await b.app.close().catch(() => {});
  fs.renameSync(ort, `${ort}-away`);
  try {
    const c = await launch('c', 'C', { width: 1280, height: 800, audio: B });
    try {
      const m2 = await req(a.page, 'meet.create', { title: 'Speech runtime missing' }) as MeetingInfo;
      await c.page.locator('.lens-bar .lens', { hasText: 'Meet' }).click();
      await c.page.getByLabel('Meeting ID or link').fill(m2.id);
      await c.page.locator('.meet-join').getByRole('button', { name: 'Join' }).click();
      await c.page.getByRole('button', { name: 'Leave Room' }).waitFor({ timeout: 25000 });
      await c.page.locator('.written-tag.failed').waitFor({ timeout: 30000 });
      await c.page.getByRole('button', { name: /^Captions/ }).click();
      await c.page.locator('.cc-status.failed').waitFor({ timeout: 10000 });
      console.log('FAILED STATE', await c.page.locator('.cc-status.failed').innerText());
      await shot(c.page, '04-not-writing');
      fs.renameSync(`${ort}-away`, ort);
      await c.page.locator('.written-tag.writing').waitFor({ timeout: 60000 });
      await shot(c.page, '05-recovered');
    } finally { await c.app.close().catch(() => {}); }
  } finally { if (fs.existsSync(`${ort}-away`)) fs.renameSync(`${ort}-away`, ort); }
  console.log('PACKAGED MEETING E2E PASSED');
} catch (err) {
  await shot(a.page, 'zz-failed').catch(() => {});
  console.log('PAGE TEXT', (await a.page.locator('body').innerText().catch(() => '')).slice(0, 3000));
  throw err;
} finally {
  await a.app.close().catch(() => {});
  await b.app.close().catch(() => {});
  await hub.stop?.();
}
process.exit(0);
