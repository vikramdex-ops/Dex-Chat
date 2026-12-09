// The ask to write a Direct call down, at a phone's size (390 x 844, the layout the phone app
// uses: it runs this same renderer). Priya, at a desk, asks; Ravi, on the phone layout, sees the
// prompt whole with both buttons inside the screen and says "Not now": both are told, nothing
// changes. Then Ravi asks from the phone layout and Priya agrees: the phone shows the notice and
// the new tag. Screenshots in out/writedown-phone.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, sleep, OUT } from './harness.mts';
import type { RoomInfo } from '../../../packages/core/src/index.ts';

const SHOTS = path.join(OUT, 'writedown-phone');
fs.mkdirSync(SHOTS, { recursive: true });
const { hub } = await startOffice('writedown-phone');
const a = await launch('priya', 'Priya Raman', { width: 1280, height: 800 });
const b = await launch('ravi', 'Ravi Kumar', { width: 390, height: 844 });
const req = (p: any, op: string, data: unknown) => p.evaluate(([o, d]: [string, unknown]) => (window as any).dex.request(o, d), [op, data]);
const shot = (p: any, name: string) => p.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const theRoom = async (p: any) => (await req(p, 'room.list', {}) as RoomInfo[])[0];
/** The element is wholly inside the screen and not covered where its middle is. */
const onScreen = (p: any, sel: string) => p.evaluate((s: string) => {
  const el = document.querySelector(s);
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && !!top && (el === top || el.contains(top));
}, sel);

try {
  const win = await b.app.browserWindow(b.page);
  await win.evaluate((w: any) => w.setSize(390, 844));
  await b.page.setViewportSize({ width: 390, height: 844 });
  const ravi = hub.store.activeUsers().find((u) => /ravi/.test(u.account))!.id;
  await req(a.page, 'conv.create', { kind: 'direct', members: [ravi] });
  for (const p of [a.page, b.page]) { await p.reload(); await p.locator('.frame').waitFor(); }
  await a.page.getByRole('button', { name: /^Direct/ }).first().click();
  await a.page.locator('.sb-row', { hasText: 'Ravi Kumar' }).first().click({ timeout: 15000 });
  await a.page.getByTitle('Open a Room with voice').click();
  await b.page.locator('.room-banner').getByRole('button', { name: 'Join with voice' }).click({ timeout: 20000 });
  for (const p of [a.page, b.page]) await p.getByRole('button', { name: 'Leave Room' }).waitFor({ timeout: 25000 });
  const direct = await theRoom(a.page);

  // ------------------------------------------------------------ asked on the phone: the prompt is whole, and "Not now" works
  await a.page.locator('.write-down-btn').click();
  const ask = b.page.locator('.room-write-ask');
  await ask.waitFor({ timeout: 15000 });
  await sleep(500); // its drop-in animation
  assert.match(await ask.innerText(), /Priya Raman asks to make this a meeting that is written down/);
  assert.ok(await onScreen(b.page, '.room-write-ask'), 'the prompt is inside the phone screen');
  assert.ok(await onScreen(b.page, '.room-write-ask .rb-btn.solid'), 'Agree is inside the screen and can be tapped');
  assert.ok(await onScreen(b.page, '.room-write-ask .rb-btn.plain'), 'Not now is inside the screen and can be tapped');
  await shot(b.page, '01-phone-is-asked');
  await ask.getByRole('button', { name: 'Not now' }).click();
  await b.page.locator('.toast', { hasText: 'You declined. The call is not written down.' }).waitFor({ timeout: 15000 });
  await a.page.locator('.toast', { hasText: 'Ravi Kumar declined. The call is not written down.' }).waitFor({ timeout: 15000 });
  await ask.waitFor({ state: 'detached', timeout: 15000 });
  const still = await theRoom(b.page);
  assert.ok(still.id === direct.id && still.convId === direct.convId && !still.transcribe && !still.writtenFrom && !still.writeAsk, 'declined: the call is as it was');
  await shot(b.page, '02-phone-declined');

  // ------------------------------------------------------------ asking from the phone; the desk agrees
  const btn = b.page.locator('.write-down-btn');
  await btn.scrollIntoViewIfNeeded({ timeout: 15000 });
  await shot(b.page, '03-phone-can-ask');
  await btn.click();
  await b.page.locator('.room-held-by-others', { hasText: 'You asked to make this a meeting' }).waitFor({ timeout: 15000 });
  await shot(b.page, '04-phone-waits');
  await a.page.locator('.room-write-ask').getByRole('button', { name: 'Agree' }).click({ timeout: 15000 });
  await b.page.locator('.toast', { hasText: 'This call is now a meeting' }).waitFor({ timeout: 15000 });
  const now = await theRoom(b.page);
  assert.ok(now.id === direct.id && now.transcribe && now.writtenFrom && now.meetingKind === 'instant');
  assert.equal(now.hostId, ravi, 'the person who asked runs the meeting');
  await b.page.locator('.written-tag').first().waitFor({ timeout: 15000 });
  assert.notEqual(await b.page.locator('.written-tag').first().innerText(), 'NOT WRITTEN DOWN');
  await sleep(600);
  await shot(b.page, '05-phone-now-a-meeting');
  console.log('WRITEDOWN-PHONE E2E PASSED');
} finally {
  for (const x of [a, b]) await x.app.close().catch(() => {});
  await hub.stop?.();
}
process.exit(0);
