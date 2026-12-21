// Group controls, end to end (docs/GROUPS.md). Priya (the app) starts a group from the Project group template with a
// project number someone already uses (the existing group is offered, and its people as a starting list), sets her
// alert level, adds a keyword, adds a link to the links bar, duplicates the group and saves it as a template. Ravi
// (scripted) asks to join a closed group she lets people find; she lets him in from Desk ▸ Groups. Then, made an
// administrator, she finds the groups under Control room ▸ Groups and puts a quiet one on its owner's Desk.
//
//   npm run build -w @dex/web && npm run build -w @dex/desktop && POL1_ISOLATED=1 node apps/desktop/e2e/group-controls.mts
import assert from 'node:assert/strict';
import path from 'node:path';
import { createIdentity } from '../../../packages/core/src/index.ts';
import { HubClient } from '../../../packages/core/src/hub-client.ts';
import { OUT, launch, sleep, startOffice } from './harness.mts';

const step = (s: string) => console.log(`· ${s}`);
const until = async (what: string, fn: () => Promise<boolean>, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return; await sleep(200); } throw new Error(`timed out: ${what}`); };

const { hub, owner } = await startOffice('group-controls');
const ravi = new HubClient({ identity: createIdentity(), account: { username: 'ravi', domain: 'DEX', displayName: 'Ravi Kumar', hostname: 'RAVI-PC' } });
ravi.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
await new Promise<void>((r) => { const on = (s: { kind: string }) => { if (s.kind === 'ready') { ravi.off('state', on); r(); } }; ravi.on('state', on); });
const raviEvents: Array<[string, any]> = [];
ravi.on('event', (name: string, d: any) => raviEvents.push([name, d]));

const a = await launch('priya', 'Priya Raman', { width: 1360, height: 900 });
const p = a.page;
const req = (op: string, data?: unknown) => p.evaluate(([o, d]: [string, unknown]) => (window as any).dex.request(o, d), [op, data] as [string, unknown]);
const conv = async (id: string) => ((await req('conv.list')) as any[]).find((c) => c.id === id);
const open = (id: string) => p.evaluate((x: string) => window.dispatchEvent(new CustomEvent('dex-open', { detail: x })), id);
const dlg = p.locator('.dialog').last();
let failed = false;

try {
  const users = (await owner.request('directory.list')).users as any[];
  const id = (u: string) => users.find((x) => x.account.endsWith(u))!.id;
  const raviId = id('ravi'); const priyaId = id('priya');
  // a group someone already runs for P-00001, open, with Ravi in it
  const existing = await owner.request('conv.create', { kind: 'space', name: 'Piping P-00001', private: false, members: [raviId], project: 'P-00001' });

  // ------------------------------------------------------------ New Space: template + project number
  await p.getByRole('button', { name: /^Spaces/ }).first().click();
  await p.locator('.icon-btn.accent[title="New Space"]').click({ timeout: 15000 });
  await dlg.locator('.seg[aria-label="Kind"] button', { hasText: 'Space' }).click();
  await dlg.locator('.template-card', { hasText: 'Project group' }).waitFor({ timeout: 10000 });
  const cards = (await dlg.locator('.template-card b').allInnerTexts()).map((t) => t.trim());
  step(`Start from: ${cards.join(' | ')}`);
  assert.deepEqual(cards.slice(0, 5), ['Blank group', 'Project group', 'Discipline team', 'Client or consultant channel', 'Announcements']);
  await dlg.locator('.template-card', { hasText: 'Project group' }).click();
  await p.locator('#sp-name').fill('Stress P-00001');
  await p.locator('#sp-job').fill('P-00001');
  const hint = dlg.locator('.project-hint');
  await hint.waitFor({ timeout: 10000 });
  step(`project number already used: ${(await hint.innerText()).replace(/\s+/g, ' ')}`);
  assert.ok(await hint.getByRole('button', { name: /Piping P-00001 · Join/ }).isVisible(), 'the open group with that number is offered');
  await hint.getByRole('button', { name: /Start with the \d+ people on P-00001/ }).click();
  await dlg.getByRole('button', { name: 'Next: add people' }).click();
  await until('Ravi is ticked from the starting list', async () => (await dlg.locator('.picker-row.on', { hasText: 'Ravi Kumar' }).count()) === 1);
  await dlg.getByRole('button', { name: /^Create Space/ }).click();
  await until('the group is made', async () => ((await req('conv.list')) as any[]).some((c) => c.name === 'Stress P-00001'));
  const made = ((await req('conv.list')) as any[]).find((c) => c.name === 'Stress P-00001');
  assert.equal(made.project, 'P-00001');
  assert.equal(made.mentionPolicy, 'moderators', 'Project group: @everyone is the owner and admins');
  assert.equal(made.linkPolicy, 'moderators');
  assert.ok(made.members.includes(raviId), 'Ravi came from the starting list');
  step(`made from the template: project ${made.project}, @everyone ${made.mentionPolicy}, pins ${made.pinPolicy}, links ${made.linkPolicy}, ${made.members.length} people`);
  await p.locator('.pane-head').first().waitFor({ timeout: 10000 });

  // ------------------------------------------------------------ Notify me + keyword
  await p.locator('.pane-head .head-more').click({ timeout: 15000 });
  const radios = (await p.locator('.head-menu [role="menuitemradio"]').allInnerTexts()).map((t) => t.trim());
  step(`Notify me: ${radios.join(' | ')}`);
  assert.deepEqual(radios, ['Everything', 'Mentions and replies only', 'Nothing']);
  await p.getByRole('menuitemradio', { name: 'Mentions and replies only' }).click();
  await until('the level is kept', async () => (await conv(made.id)).notify === 'mentions');
  await p.locator('.pane-head .sheet-no', { hasText: '@ only' }).waitFor({ timeout: 8000 });
  step('header shows "@ only"');
  await req('notify.keywords.set', { words: ['P-00001'] });
  assert.deepEqual(((await req('notify.keywords.get')) as any).words, ['P-00001']);

  // ------------------------------------------------------------ links bar
  await p.locator('.pane-head .head-more').click();
  await p.getByRole('menuitem', { name: 'Group links…' }).click();
  await dlg.locator('input[id^="gl-title-"]').fill('Drawing register');
  await dlg.locator('input[id^="gl-url-"]').fill('\\\\fileserver\\projects\\P-00001\\register.xlsx');
  await dlg.getByText(/^Share path/).waitFor();
  await dlg.getByRole('button', { name: 'Add link' }).click();
  await until('the link is on the hub', async () => ((await conv(made.id)).links ?? []).length === 1);
  await p.keyboard.press('Escape');
  const bar = p.locator('nav.group-links');
  await bar.waitFor({ timeout: 8000 });
  step(`links bar: ${(await bar.innerText()).replace(/\s+/g, ' ')}`);
  assert.match(await bar.innerText(), /Drawing register/);
  await p.screenshot({ path: path.join(OUT, 'group-controls-links.png') });

  // ------------------------------------------------------------ Duplicate, Save as a template
  await p.locator('.pane-head .head-more').click();
  await p.getByRole('menuitem', { name: 'Group details…' }).click();
  const details = p.locator('.group-details');
  await details.waitFor({ timeout: 8000 });
  await details.getByRole('button', { name: 'Save as a template…' }).click();
  await p.locator('#tpl-name').fill('Stress project');
  await p.getByRole('button', { name: 'Save template' }).click();
  await until('the template is saved', async () => ((await req('group.templates.list')) as any[]).some((t) => t.name === 'Stress project'));
  const tpl = ((await req('group.templates.list')) as any[]).find((t) => t.name === 'Stress project');
  assert.equal(tpl.links.length, 1, 'the template keeps the link');
  await details.getByRole('button', { name: 'Duplicate this group…' }).click();
  await p.locator('#dup-name').fill('Stress P-00002');
  await p.locator('#dup-job').fill('P-00002');
  await p.getByRole('button', { name: 'Duplicate', exact: true }).click();
  await until('the copy is made', async () => ((await req('conv.list')) as any[]).some((c) => c.name === 'Stress P-00002'));
  const copy = ((await req('conv.list')) as any[]).find((c) => c.name === 'Stress P-00002');
  assert.deepEqual(copy.members, [priyaId], 'people only when asked');
  assert.equal(copy.links?.length, 1, 'the links came along');
  assert.equal(copy.mentionPolicy, 'moderators');
  step(`template "${tpl.name}" (${tpl.links.length} link); copy "${copy.name}" ${copy.project}, ${copy.members.length} person, ${copy.links.length} link`);

  // ------------------------------------------------------------ join request
  const closed = await req('conv.create', { kind: 'space', name: 'Client review', private: true, members: [] }) as any;
  await open(closed.id);
  await p.locator('.pane-head .head-more').click({ timeout: 15000 });
  await p.getByRole('menuitem', { name: 'Group details…' }).click();
  await details.waitFor({ timeout: 8000 });
  await details.locator('.toggle-row', { has: p.getByRole('switch', { name: /find it by name/ }) }).click();
  await until('findable', async () => (await conv(closed.id)).findable === true);
  await p.keyboard.press('Escape');
  const findable = await ravi.request('group.findable') as any[];
  assert.ok(findable.some((g) => g.id === closed.id), 'Ravi finds it by name');
  await ravi.request('group.join.ask', { convId: closed.id, note: 'For the review comments' });
  await p.getByRole('button', { name: /^Desk/ }).first().click();
  await p.getByRole('tab', { name: /Groups/ }).or(p.locator('.sheet-tabs button', { hasText: 'Groups' })).first().click();
  const row = p.locator('.desk-row', { hasText: 'asks to join' });
  await row.waitFor({ timeout: 10000 });
  step(`Desk ▸ Groups: ${(await row.innerText()).replace(/\s+/g, ' ')}`);
  await p.screenshot({ path: path.join(OUT, 'group-controls-desk.png') });
  await row.getByRole('button', { name: 'Let in' }).click();
  await until('Ravi is in', async () => (await conv(closed.id)).members.includes(raviId));
  await until('Ravi hears it', async () => raviEvents.some(([n, d]) => n === 'group.join.answered' && d.approved === true));
  step('Ravi let in; he was told');

  // ------------------------------------------------------------ Control room ▸ Groups
  await owner.request('admin.setRole', { userId: priyaId, role: 'admin' });
  await p.reload(); await p.locator('.frame').waitFor({ timeout: 20000 });
  await p.locator('.me-btn').click();
  await p.getByRole('menuitem', { name: /Control room/ }).click();
  await p.getByRole('button', { name: /^Groups/ }).first().click();
  const table = p.locator('.groups-admin-table');
  await table.waitFor({ timeout: 10000 });
  const rows = (await table.locator('tbody tr').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
  step(`Control room ▸ Groups: ${rows.length} rows; ${rows.slice(0, 3).join(' / ')}`);
  assert.ok(rows.some((r) => r.includes('Piping P-00001') && r.includes('Vikram Shah')), 'the group Priya is not in is listed, with its owner');
  await table.locator('tr', { hasText: 'Piping P-00001' }).getByRole('button', { name: 'Details' }).click();
  await p.getByRole('button', { name: 'Put it on their Desk' }).click();
  await until('the owner has it on the Desk', async () => ((await owner.request('group.desk')) as any).suggestions.some((s: any) => s.convId === existing.id && s.kind === 'nudge'));
  await p.screenshot({ path: path.join(OUT, 'group-controls-admin.png') });
  step('put on Vikram\'s Desk');

  console.log('GROUP CONTROLS E2E PASSED'); // the words run.mjs looks for
} catch (e) {
  failed = true;
  console.error('FAILED group-controls:', (e as Error).stack ?? e);
  await p.screenshot({ path: path.join(OUT, 'group-controls-failed.png') }).catch(() => {});
} finally {
  await a.app.close().catch(() => {});
  ravi.disconnect(); owner.disconnect();
  await hub.stop().catch(() => {});
  process.exit(failed ? 1 : 0);
}
