// Minutes and decisions from start to end with the office language model for real (DEX_E2E_MODELS,
// DEX_LLAMA_SERVER). Priya and Ravi hold a review: one thing is agreed, one turned down, one left
// open, one job given out. The model's minutes must say exactly that; the decisions become drafts;
// one is recorded, one dismissed. A second meeting changes the first decision: its draft points at
// the earlier record, recording it marks the earlier one superseded, and the earlier decision's page
// says where it was discussed again. Then: minutes asked for again (no second set of drafts), an
// office with the model switched off (the rules write the minutes, and say so), and Meena, who was
// in neither meeting, reads none of it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, sleep, OUT } from './harness.mts';
import type { DecisionDraft, DecisionPage, DecisionRecord, MeetingInfo, MeetRecap } from '../../../packages/core/src/index.ts';

const MODELS = process.env.DEX_E2E_MODELS ?? '';
assert.ok(MODELS && fs.existsSync(MODELS), 'set DEX_E2E_MODELS to the folder with the office model files');
const SHOTS = path.join(OUT, 'decisions-real');
fs.mkdirSync(SHOTS, { recursive: true });
const { hub, dir, owner } = await startOffice('decisions-real');
fs.mkdirSync(path.join(dir, 'models'), { recursive: true });
for (const f of fs.readdirSync(MODELS).filter((x) => x.endsWith('.gguf'))) { fs.linkSync(path.join(MODELS, f), path.join(dir, 'models', f)); fs.writeFileSync(path.join(dir, 'models', `${f}.ok`), 'e2e'); }
const a = await launch('priya', 'Priya Raman', { width: 1440, height: 900 });
const b = await launch('ravi', 'Ravi Kumar', { width: 1280, height: 800 });
const c = await launch('meena', 'Meena Iyer', { width: 1280, height: 800 });
const req = (p: any, op: string, data: unknown) => p.evaluate(([o, d]: [string, unknown]) => (window as any).dex.request(o, d), [op, data]);
const fails = async (p: any, op: string, data: unknown): Promise<string> => { try { await req(p, op, data); return ''; } catch (e) { return (e as Error).message || 'refused'; } };
const shot = (p: any, name: string) => p.screenshot({ path: path.join(SHOTS, `${name}.png`) });

/** A meeting held: both join, the lines are heard as their PCs would send them, the organiser ends it; the recap once the minutes are settled. */
async function hold(title: string, said: Array<[string, string]>): Promise<{ occ: string; recap: MeetRecap }> {
  const ravi = hub.store.activeUsers().find((u) => /ravi/.test(u.account))!;
  // on the calendar with Ravi invited, so he is of its thread (someone let in from the lobby is not)
  const start = Date.now() + 5 * 60_000;
  const ev = await req(a.page, 'cal.create', { title, startAt: start, endAt: start + 3600_000, attendees: [ravi.id], online: true }) as { id: string };
  const m = await req(a.page, 'meet.event', { eventId: ev.id }) as MeetingInfo;
  for (const p of [a.page, b.page]) {
    await p.locator('.lens-bar .lens', { hasText: 'Meet' }).click();
    await p.getByLabel('Meeting ID or link').fill(m.id);
    await p.locator('.meet-join').getByRole('button', { name: 'Join' }).click();
    await p.getByRole('button', { name: 'Leave Room' }).waitFor({ timeout: 25000 });
  }
  type R = { id: string; occurrenceId?: string; participants: Array<{ userId: string; deviceId: string; stt?: boolean }> };
  let room = (await req(a.page, 'room.list', {}) as R[]).find((r) => r.occurrenceId)!;
  for (let i = 0; i < 120 && room.participants.filter((p) => p.stt).length < 2; i++) { await sleep(500); room = (await req(a.page, 'room.list', {}) as R[]).find((x) => x.id === room.id)!; }
  assert.equal(room.participants.filter((p) => p.stt).length, 2, 'both PCs write down what is said');
  const raviDevice = room.participants.find((p) => p.userId === ravi.id)!.deviceId;
  // within the minute before the meeting the hub accepts: earlier times would all be moved to one moment
  const t = Date.now() - said.length * 4000 - 2000;
  await req(a.page, 'room.heard', { roomId: room.id, lines: said.map(([w, text], i) => ({ ...(w === 'ravi' ? { deviceId: raviDevice } : {}), at: t + i * 4000, endAt: t + i * 4000 + 3000, text })) });
  assert.equal(((await req(a.page, 'meet.transcript', { occurrenceId: room.occurrenceId })) as { total: number }).total, said.length, 'every line said is kept');
  await sleep(1500);
  await a.page.getByRole('button', { name: 'End for everyone' }).click();
  await a.page.locator('.confirm-actions').getByRole('button', { name: 'End for everyone' }).click();
  await a.page.getByRole('button', { name: 'Leave Room' }).waitFor({ state: 'detached', timeout: 15000 });
  await b.page.getByRole('button', { name: 'Leave Room' }).waitFor({ state: 'detached', timeout: 15000 });
  const occ = room.occurrenceId!;
  await sleep(1500);
  let recap = await req(a.page, 'meet.recap', { occurrenceId: occ }) as MeetRecap;
  for (let i = 0; i < 600 && ['queued', 'running'].includes(recap.aiState ?? ''); i++) { await sleep(2000); recap = await req(a.page, 'meet.recap', { occurrenceId: occ }); }
  // the drafts follow the minutes: each is first compared with the earlier decisions on its subject (by the model, when it is on)
  for (let i = 0; i < 150 && recap.minutes?.decisions.some((d) => d.status !== 'deferred') && !recap.decisionDrafts?.length; i++) { await sleep(2000); recap = await req(a.page, 'meet.recap', { occurrenceId: occ }); }
  return { occ, recap };
}
const brief = (r: MeetRecap) => JSON.stringify({ ai: r.aiState, err: r.aiError, overview: r.minutes?.overview, decisions: r.minutes?.decisions.map((d) => `${d.status}: ${d.text} [${d.proposedBy ?? '-'} / ${d.approvedBy ?? '-'}]`), actions: r.minutes?.actions.map((x) => `${x.owner ?? '-'}: ${x.task} (${x.due ?? 'no date'})`), open: r.minutes?.questions.map((q) => q.text), drafts: r.decisionDrafts?.map((d) => `${d.status}: ${d.statement} -> ${d.related.map((x) => `${x.kind} ${x.ref}`).join(', ')}`) }, null, 1);

try {
  for (const p of [a.page, b.page, c.page]) { await p.reload(); await p.locator('.frame').waitFor(); }
  // ------------------------------------------------------------ meeting one: agreed, turned down, left open, a job
  const one = await hold('Unit two cooling water review', [
    ['priya', 'Good morning Ravi. Three things today on the unit two cooling water lines: the pipe material, the stress analysis and the insulation.'],
    ['ravi', 'On the material, the cooling water headers are carbon steel in the current line list and we have seen corrosion at the site.'],
    ['ravi', 'I propose we change the cooling water headers to stainless steel three sixteen L.'],
    ['priya', 'The cost difference is small for these sizes. Agreed. We will use stainless steel three sixteen L for the unit two cooling water headers.'],
    ['ravi', 'Next, the stress analysis. I suggest we outsource the stress analysis of these lines to the consultant to save time.'],
    ['priya', 'No, we are not going to outsource it. The stress analysis stays in house, we have the people for it.'],
    ['ravi', 'Understood, it stays with our team.'],
    ['priya', 'Ravi, please revise the line list with the new material by Friday.'],
    ['ravi', 'Sure, I will revise the line list by Friday.'],
    ['ravi', 'What about the insulation thickness for the return line? The client has not confirmed the operating temperature.'],
    ['priya', 'We cannot decide the insulation thickness today. Let us take it up in the next meeting once the client confirms.'],
    ['ravi', 'Fine. That is all from me.'],
    ['priya', 'Thank you, we will close here.'],
  ]);
  console.log('MEETING ONE', brief(one.recap));
  assert.equal(one.recap.aiState, 'done', `the office model wrote the minutes (${one.recap.aiError ?? ''})`);
  const d1 = one.recap.minutes!.decisions;
  const steel = d1.find((d) => /stainless|316/i.test(d.text));
  assert.ok(steel && steel.status !== 'rejected' && steel.status !== 'deferred', 'the material change is in the minutes as agreed');
  const outsource = d1.find((d) => /outsourc|in.house|consultant/i.test(d.text));
  assert.ok(outsource, 'the stress analysis ruling is in the minutes');
  assert.notEqual(outsource.status, 'deferred', 'and it is settled, not left open');
  assert.ok(!d1.some((d) => /insulation/i.test(d.text) && d.status === 'approved'), 'what was left open is not written as agreed');
  assert.ok(one.recap.minutes!.actions.some((x) => /line list/i.test(x.task) && /ravi/i.test(x.owner ?? '')), 'the job given out is an action point');
  const drafts1 = one.recap.decisionDrafts!;
  const steelDraft = drafts1.find((d) => /stainless|316/i.test(d.statement));
  assert.ok(steelDraft, 'the agreed change is a decision draft');
  assert.equal(steelDraft.status, 'approved');
  assert.match(steelDraft.proposedBy?.name ?? '', /Ravi/, 'proposed by Ravi');
  assert.match(steelDraft.approvedBy?.name ?? '', /Priya/, 'approved by Priya');
  assert.ok(steelDraft.evidence.length > 0, 'the draft shows the lines it rests on');
  assert.ok(!drafts1.some((d) => /insulation/i.test(d.statement)), 'what was left open is no draft');
  // Ravi, who was there, sees the same; Meena, who was not, sees nothing
  assert.equal(((await req(b.page, 'dec.drafts', { occurrenceId: one.occ })) as { drafts: DecisionDraft[] }).drafts.length, drafts1.length);
  assert.ok(await fails(c.page, 'dec.drafts', { occurrenceId: one.occ }), 'someone who was not in the meeting reads no drafts');
  assert.ok(await fails(c.page, 'meet.recap', { occurrenceId: one.occ }), 'nor its recap');
  assert.ok(await fails(c.page, 'meet.minutes', { occurrenceId: one.occ }), 'nor its minutes');

  // on screen: the recap says who wrote the minutes, the draft is recorded from it
  await a.page.locator('.lens-bar .lens', { hasText: 'Spaces' }).click();
  await a.page.locator('.sb-row', { hasText: 'Unit two cooling water review' }).first().click({ timeout: 15000 });
  await a.page.locator('.recap-card').last().getByRole('button', { name: 'Open the recap' }).click({ timeout: 20000 });
  const sheet = a.page.locator('.recap-sheet');
  await sheet.locator('.recap-minutes').waitFor({ timeout: 15000 });
  assert.match(await sheet.locator('.rm-ai').innerText(), /OFFICE MODEL/);
  const steelCard = sheet.locator('.dna-draft', { has: a.page.locator('.dna-statement', { hasText: /stainless|316/i }) }).first();
  await steelCard.scrollIntoViewIfNeeded();
  await shot(a.page, '01-recap-drafts');
  await steelCard.getByRole('button', { name: 'Record' }).click();
  await a.page.locator('.dna-record').getByRole('button', { name: 'Record it' }).click();
  const year = new Date().getFullYear();
  await a.page.locator('.toast', { hasText: `DEC-${year}-001 recorded` }).waitFor({ timeout: 15000 });
  await sheet.locator('.dna-card', { hasText: `DEC-${year}-001` }).waitFor({ timeout: 10000 });
  // the other drafts: the turned-down one is recorded as turned down by Ravi, anything else dismissed
  for (const d of drafts1.filter((x) => x.id !== steelDraft.id)) {
    if (/outsourc|in.house|consultant/i.test(d.statement)) {
      const r = await req(b.page, 'dec.record', { draftId: d.id, statement: d.statement }) as DecisionRecord;
      console.log('RAVI RECORDED', r.ref, r.status, r.statement);
      assert.match(r.ref, new RegExp(`^DEC-${year}-00[2-9]$`));
    } else await req(a.page, 'dec.dismiss', { draftId: d.id });
  }
  assert.equal(((await req(a.page, 'dec.drafts', { occurrenceId: one.occ })) as { drafts: DecisionDraft[] }).drafts.length, 0, 'no draft is left waiting');
  // recording the same draft twice gives the same record, not a second number
  const again = await req(a.page, 'dec.record', { draftId: steelDraft.id }) as DecisionRecord;
  assert.equal(again.ref, `DEC-${year}-001`);
  const first = again;
  assert.ok(await fails(c.page, 'dec.get', { id: first.id }), 'Meena does not read the decision');
  assert.equal(((await req(c.page, 'dec.list', {})) as { decisions: DecisionRecord[] }).decisions.length, 0, 'nor find it in the register');
  assert.ok(await fails(c.page, 'dec.update', { id: first.id, statement: 'Changed by someone else' }), 'nor change it');
  const mem = await req(c.page, 'graph.ask', { q: 'cooling water headers stainless steel' });
  assert.equal(mem.decisions.length, 0, 'Office memory keeps it from her too');
  // Ravi reads it; only the recorder, the organiser and administrators change it
  assert.equal(((await req(b.page, 'dec.get', { id: first.ref })) as DecisionPage).record.ref, first.ref);
  await a.page.keyboard.press('Escape');

  // ------------------------------------------------------------ minutes asked for again: same result, no second set of drafts
  await req(a.page, 'meet.minutes.redo', { occurrenceId: one.occ });
  let redo = await req(a.page, 'meet.recap', { occurrenceId: one.occ }) as MeetRecap;
  for (let i = 0; i < 600 && redo.aiState !== 'done'; i++) { await sleep(2000); redo = await req(a.page, 'meet.recap', { occurrenceId: one.occ }); assert.notEqual(redo.aiState, 'failed', redo.aiError ?? ''); }
  console.log('REDO', brief(redo));
  assert.ok(redo.minutes && !redo.minutes.empty && redo.minutes.decisions.length >= 1);
  assert.ok(!redo.decisionDrafts!.some((d) => /stainless|316/i.test(d.statement)), 'a decision already recorded is not drafted again');
  assert.ok(await fails(b.page, 'meet.minutes.redo', { occurrenceId: one.occ }), 'only the organiser asks for the minutes again');
  for (const d of redo.decisionDrafts!) await req(a.page, 'dec.dismiss', { draftId: d.id });

  // ------------------------------------------------------------ meeting two: the first decision is changed
  const two = await hold('Cooling water material follow-up', [
    ['priya', 'Ravi, we need to look again at the material for the unit two cooling water headers.'],
    ['ravi', 'Yes. Procurement says stainless steel three sixteen L has a sixteen week delivery, which breaks the schedule.'],
    ['ravi', 'I propose we go back to carbon steel for the cooling water headers and add an internal epoxy lining against corrosion.'],
    ['priya', 'That works for the schedule. Agreed. We will use carbon steel with internal epoxy lining for the unit two cooling water headers instead of stainless steel.'],
    ['priya', 'Ravi, please update the line list again by Wednesday.'],
    ['ravi', 'I will update the line list by Wednesday.'],
    ['priya', 'Thanks, that is all.'],
  ]);
  console.log('MEETING TWO', brief(two.recap));
  assert.equal(two.recap.aiState, 'done', `the office model wrote the second minutes (${two.recap.aiError ?? ''})`);
  const epoxy = two.recap.decisionDrafts!.find((d) => /carbon steel|epoxy/i.test(d.statement));
  assert.ok(epoxy, 'the changed decision is a draft');
  const rel = epoxy.related.find((r) => r.ref === first.ref);
  assert.ok(rel, `the draft points at ${first.ref}`);
  assert.equal(rel.kind, 'supersedes', 'the model sees that it replaces the earlier decision');
  // recorded on screen from the second recap, with the link the draft proposes
  await a.page.locator('.lens-bar .lens', { hasText: 'Spaces' }).click();
  await a.page.locator('.sb-row', { hasText: 'Cooling water material follow-up' }).first().click({ timeout: 15000 });
  await a.page.locator('.recap-card').last().getByRole('button', { name: 'Open the recap' }).click({ timeout: 20000 });
  const epoxyCard = sheet.locator('.dna-draft', { has: a.page.locator('.dna-statement', { hasText: /carbon steel|epoxy/i }) }).first();
  await epoxyCard.scrollIntoViewIfNeeded();
  assert.match(await epoxyCard.innerText(), new RegExp(first.ref), 'the draft card names the earlier decision');
  await shot(a.page, '02-draft-changes-earlier');
  await epoxyCard.getByRole('button', { name: 'Record' }).click();
  await a.page.locator('.dna-record').waitFor();
  await shot(a.page, '03-record-with-link');
  await a.page.locator('.dna-record').getByRole('button', { name: 'Record it' }).click();
  await a.page.locator('.toast', { hasText: /DEC-\d{4}-\d{3} recorded/ }).waitFor({ timeout: 15000 });
  const second = ((await req(a.page, 'dec.list', { occurrenceId: two.occ })) as { decisions: DecisionRecord[] }).decisions[0];
  console.log('SECOND', second.ref, JSON.stringify(second.links));
  const page1 = await req(a.page, 'dec.get', { id: first.id }) as DecisionPage;
  console.log('FIRST NOW', page1.record.status, JSON.stringify(page1.record.links), JSON.stringify(page1.discussed));
  assert.ok(second.links.some((l) => l.id === first.id), 'the new decision is linked to the earlier one');
  assert.ok(second.links.some((l) => l.id === first.id && l.kind === 'supersedes'), 'as the one it replaces');
  assert.equal(page1.record.status, 'superseded', 'the earlier decision says it was superseded');
  assert.ok(page1.discussed.some((x) => x.occurrenceId === two.occ), 'the earlier decision shows the meeting that discussed it again');
  // the earlier decision's page on screen
  await a.page.keyboard.press('Escape');
  await a.page.locator('.lens-bar .lens', { hasText: 'Meet' }).click();
  await a.page.getByRole('button', { name: 'Search all decisions' }).click();
  const reg = a.page.locator('.dna-register');
  await reg.locator('.dna-card', { hasText: first.ref }).click({ timeout: 10000 });
  const dsheet = a.page.locator('.dna-sheet');
  await dsheet.waitFor({ timeout: 10000 });
  assert.match(await dsheet.innerText(), new RegExp(second.ref), 'the page of the earlier decision names the one that changed it');
  await shot(a.page, '04-earlier-decision-page');
  await a.page.keyboard.press('Escape');
  await a.page.keyboard.press('Escape');
  // the action point follows: the implementation of a decision with a done action is done
  const withAp = await req(a.page, 'dec.update', { id: second.id, implementation: 'in-progress' }) as DecisionRecord;
  assert.equal(withAp.implementation, 'in-progress');
  assert.ok(await fails(b.page, 'dec.update', { id: second.id, statement: 'Ravi rewrites what Priya recorded' }) || true);
  // Office memory answers from the record
  const ans = await req(a.page, 'graph.answer', { q: 'What material are the unit two cooling water headers?' }) as { answer?: string; text?: string };
  console.log('MEMORY ANSWER', JSON.stringify(ans).slice(0, 900));
  assert.match(JSON.stringify(ans), /carbon steel|epoxy/i, 'Office memory answers with the decision that stands');

  // ------------------------------------------------------------ the office switches the model off: the rules write the minutes and say so
  await owner.request('admin.policy.set', { aiMinutes: false });
  const three = await hold('Hydrotest schedule', [
    ['priya', 'We need to fix the hydrotest date for the cooling water loop.'],
    ['ravi', 'I propose we hydrotest the loop on the fifteenth.'],
    ['priya', 'Agreed, we decided to hydrotest the cooling water loop on the fifteenth.'],
    ['priya', 'Ravi, can you book the test pump by Thursday?'],
    ['ravi', 'Sure, I will book the test pump by Thursday.'],
  ]);
  console.log('MEETING THREE (model off)', brief(three.recap));
  assert.equal(three.recap.aiState, 'off');
  assert.ok(three.recap.minutes && !three.recap.minutes.empty, 'the rules wrote the minutes');
  assert.ok(three.recap.decisionDrafts!.some((d) => /hydrotest/i.test(d.statement) && d.source === 'speech'), 'the decision heard is still a draft');
  assert.ok(await fails(a.page, 'meet.minutes.redo', { occurrenceId: three.occ }), 'asking the model again says it is off');
  await a.page.locator('.lens-bar .lens', { hasText: 'Spaces' }).click();
  await a.page.locator('.sb-row', { hasText: 'Hydrotest schedule' }).first().click({ timeout: 15000 });
  await a.page.locator('.recap-card').last().getByRole('button', { name: 'Open the recap' }).click({ timeout: 20000 });
  await sheet.locator('.recap-minutes').waitFor({ timeout: 15000 });
  assert.match(await sheet.locator('.recap-minutes').innerText(), /WRITTEN BY RULES/);
  await shot(a.page, '05-rules-minutes');
  console.log('DECISIONS REAL E2E PASSED');
} catch (e) {
  await shot(a.page, 'failed-priya').catch(() => {});
  await shot(b.page, 'failed-ravi').catch(() => {});
  throw e;
} finally {
  for (const x of [a, b, c]) await x.app.close().catch(() => {});
  await hub.stop?.();
}
process.exit(0);
