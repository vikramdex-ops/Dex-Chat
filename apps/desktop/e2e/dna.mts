// Decision DNA, follow-ups and Office memory in the real app. Priya and Ravi hold "FST isometric
// submission review"; what is said is fed to the hub as their PCs would (room.heard), the meeting
// ends, and Priya, the organiser: records a decision from the recap (it gets DEC-YYYY-001), opens
// its page and the register, plans the follow-up, and asks Office memory about the subject.
// Screenshots (light and dark, 1440 and 390 wide) in out/dna.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, sleep, OUT } from './harness.mts';
import type { CalEvent, MeetingInfo } from '../../../packages/core/src/index.ts';

const SHOTS = path.join(OUT, 'dna');
fs.mkdirSync(SHOTS, { recursive: true });
const { hub } = await startOffice('dna');
const a = await launch('priya', 'Priya Raman', { width: 1440, height: 900 });
const b = await launch('ravi', 'Ravi Kumar', { width: 1280, height: 800 });
const req = (p: any, op: string, data: unknown) => p.evaluate(([o, d]: [string, unknown]) => (window as any).dex.request(o, d), [op, data]);
const snap = async (p: any, name: string, sizes: Array<[number, number]> = [[1440, 900]]) => {
  for (const [w, h] of sizes) {
    await p.setViewportSize({ width: w, height: h });
    await sleep(400);
    for (const t of ['light', 'dark']) {
      await p.evaluate((x: string) => { document.documentElement.dataset.theme = x; }, t);
      await sleep(300);
      await p.screenshot({ path: path.join(SHOTS, `${name}-${w}-${t}.png`) });
    }
  }
  await p.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await p.setViewportSize({ width: 1440, height: 900 });
  await sleep(250);
};
const joinById = async (p: any, id: string) => {
  await p.locator('.lens-bar .lens', { hasText: 'Meet' }).click();
  await p.getByLabel('Meeting ID or link').fill(id);
  await p.locator('.meet-join').getByRole('button', { name: 'Join' }).click();
  await p.getByRole('button', { name: 'Leave Room' }).waitFor({ timeout: 25000 });
};

try {
  for (const p of [a.page, b.page]) { await p.reload(); await p.locator('.frame').waitFor(); }
  const ravi = hub.store.activeUsers().find((u) => /ravi/.test(u.account))!;
  const start = Date.now() + 5 * 60_000;
  const ev = await req(a.page, 'cal.create', { title: 'FST isometric submission review', startAt: start, endAt: start + 3600_000, attendees: [ravi.id], online: true }) as CalEvent;
  const m = await req(a.page, 'meet.event', { eventId: ev.id }) as MeetingInfo;
  await joinById(a.page, m.id);
  await joinById(b.page, m.id);
  const room = (await req(a.page, 'room.list', {}) as Array<{ id: string; occurrenceId?: string; participants: Array<{ userId: string; deviceId: string }> }>).find((r) => r.occurrenceId)!;
  const raviDevice = room.participants.find((p) => p.userId === ravi.id)!.deviceId;
  // the PCs say their speech model is ready; until then the hub keeps nothing
  for (let i = 0; i < 120; i++) {
    const r = (await req(a.page, 'room.list', {}) as Array<{ id: string; participants: Array<{ stt?: boolean }> }>).find((x) => x.id === room.id)!;
    if (r.participants.filter((p) => p.stt).length === 2) break;
    await sleep(500);
  }
  const t = Date.now() - 120_000;
  const said: Array<[string, string]> = [
    ['priya', "Let's start with the FST isometric submission. The client keeps getting the wrong revision."],
    ['ravi', 'I propose we upload every FST isometric submission to the client portal with a transmittal number.'],
    ['priya', 'Agreed, we decided to submit all FST isometrics through the client portal with a transmittal from Monday.'],
    ['priya', 'Ravi, can you update the submission procedure by Friday?'],
    ['ravi', 'Sure, I will update the procedure by Friday.'],
    ['ravi', 'Who will train the modellers on the portal?'],
    ['priya', "Let's leave that for next time. Thank you."],
  ];
  await req(a.page, 'room.heard', { roomId: room.id, lines: said.map(([w, text], i) => ({ ...(w === 'ravi' ? { deviceId: raviDevice } : {}), at: t + i * 9000, endAt: t + i * 9000 + 7000, text })) });
  // log the heard action point from the stage card
  const card = a.page.locator('.heard-live .heard-card').first();
  await card.waitFor({ timeout: 20000 });
  await card.getByRole('button', { name: 'Log' }).click();
  await a.page.locator('.toast', { hasText: /AP-01 logged/ }).waitFor({ timeout: 15000 });
  await a.page.getByRole('button', { name: 'End for everyone' }).click();
  await a.page.locator('.confirm-actions').getByRole('button', { name: 'End for everyone' }).click();
  await a.page.getByRole('button', { name: 'Leave Room' }).waitFor({ state: 'detached', timeout: 15000 });

  // ------------------------------------------------------------ the recap: minutes, a decision heard, record it
  await a.page.locator('.lens-bar .lens', { hasText: 'Spaces' }).click();
  await a.page.locator('.sb-row', { hasText: 'FST isometric submission review' }).first().click({ timeout: 15000 });
  const rc = a.page.locator('.recap-card').last();
  await rc.waitFor({ timeout: 20000 });
  await rc.getByRole('button', { name: 'Open the recap' }).click();
  const sheet = a.page.locator('.recap-sheet');
  await sheet.locator('.recap-minutes').waitFor({ timeout: 15000 });
  await snap(a.page, '01-recap-minutes', [[1440, 900], [390, 844]]);
  const draft = sheet.locator('.dna-draft', { has: a.page.locator('.dna-statement', { hasText: /portal/i }) }).first();
  await draft.waitFor({ timeout: 20000 });
  await draft.scrollIntoViewIfNeeded();
  await snap(a.page, '02-decision-heard');
  await draft.getByRole('button', { name: 'Record' }).click();
  await a.page.locator('.dna-record').waitFor();
  await snap(a.page, '03-record-dialog', [[1440, 900], [390, 844]]);
  await a.page.locator('.dna-record').getByRole('button', { name: 'Record it' }).click();
  const year = new Date().getFullYear();
  await a.page.locator('.toast', { hasText: `DEC-${year}-001 recorded` }).waitFor({ timeout: 15000 });
  const recorded = sheet.locator('.dna-card', { hasText: `DEC-${year}-001` });
  await recorded.waitFor({ timeout: 10000 });

  // ------------------------------------------------------------ the follow-up, planned by the organiser
  const fu = sheet.locator('.fu');
  await fu.waitFor({ timeout: 15000 });
  await fu.scrollIntoViewIfNeeded();
  assert.match(await fu.innerText(), /action point|question/);
  await snap(a.page, '04-follow-up', [[1440, 900], [390, 844]]);
  await fu.getByRole('button', { name: /Create the follow-up|Put it on the next meeting/ }).click();
  await a.page.locator('.fu-done').waitFor({ timeout: 15000 });
  await snap(a.page, '05-follow-up-created');

  // ------------------------------------------------------------ the decision's page, the register
  await recorded.scrollIntoViewIfNeeded();
  await recorded.click();
  const page = a.page.locator('.dna-sheet');
  await page.waitFor({ timeout: 10000 });
  assert.match(await page.innerText(), /WHAT WAS SAID/);
  await snap(a.page, '06-decision-page', [[1440, 900], [390, 844]]);

  // ------------------------------------------------------------ Office memory on the subject
  await page.getByRole('button', { name: 'Everything on this subject' }).click();
  const og = a.page.locator('.og-sheet');
  await og.locator('.og-graph').waitFor({ timeout: 15000 });
  await sleep(1200);
  assert.match(await og.innerText(), /DEC-/);
  await snap(a.page, '07-office-memory', [[1440, 900], [390, 844]]);
  await a.page.keyboard.press('Escape');
  await a.page.keyboard.press('Escape');
  await a.page.keyboard.press('Escape');
  await sleep(400);

  // ------------------------------------------------------------ the Meet lens: memory and decisions, the register
  await a.page.locator('.lens-bar .lens', { hasText: 'Meet' }).click();
  await a.page.locator('.meet-block', { hasText: 'Decisions' }).waitFor({ timeout: 10000 });
  await a.page.locator('.meet-block', { hasText: 'Office memory' }).scrollIntoViewIfNeeded();
  await snap(a.page, '08-meet-lens');
  await a.page.getByRole('button', { name: 'Search all decisions' }).click();
  await a.page.locator('.dna-register .dna-card').first().waitFor({ timeout: 10000 });
  await snap(a.page, '09-register');
  // Ravi, a member, sees the record and finds it in Office memory
  const d = await req(b.page, 'graph.ask', { q: 'FST isometric submission' });
  assert.ok(d.decisions.length >= 1 && d.meetings.length >= 1);
  console.log('DNA E2E PASSED');
} finally {
  await a.app.close().catch(() => {});
  await b.app.close().catch(() => {});
  await hub.stop?.();
}
process.exit(0);
