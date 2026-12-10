// The three kinds of Space, end to end: a group, a project group and a meeting's chat are told apart
// in the Switchboard (sections, tiles, tags), the Pane's header and first card, and the New Space dialog.
import assert from 'node:assert/strict';
import path from 'node:path';
import { OUT, launch, sleep, startOffice } from './harness.mts';

const { hub, owner } = await startOffice('spacekinds');
const a = await launch('priya', 'Priya Raman', { width: 1280, height: 900 });
const p = a.page;
const req = (op: string, data?: unknown) => p.evaluate(([o, d]: [string, unknown]) => (window as any).dex.request(o, d), [op, data] as [string, unknown]);

try {
  // what people make
  await req('conv.create', { kind: 'space', name: 'Piping FST Iso Extraction', private: false, members: [] });
  await req('conv.create', { kind: 'space', name: 'P12513-Iso extraction', private: false, members: [] });
  await req('conv.create', { kind: 'space', name: 'Bids desk', topic: 'Budget meeting notes', private: true, members: [] });
  // what the hub makes: an instant meeting's chat, a personal room, a Calendar meeting's thread
  await req('meet.create', { title: 'LAN test' });
  await req('meet.personal').catch((e: Error) => console.log('meet.personal:', e.message));
  const now = Date.now();
  const ev: any = await req('cal.create', { title: 'Pump skid layout', startAt: now + 5 * 60_000, endAt: now + 65 * 60_000, attendees: [], online: true });
  await req('meet.thread', { eventId: ev.id }).catch((e: Error) => console.log('meet.thread:', e.message));
  await sleep(1500);

  const lens = (name: string) => p.locator('.sb-lenses button', { hasText: name }).click({ timeout: 8000 });
  const titles = () => p.locator('.sb-group-title').allInnerTexts();
  const rowsOf = async () => p.evaluate(() => [...document.querySelectorAll('.sb-group')].map((g) => ({
    title: (g.querySelector('.sb-group-title') as HTMLElement | null)?.innerText.replace(/\s+/g, ' ').trim(),
    rows: [...g.querySelectorAll('.sb-row')].map((r) => ({
      text: (r.querySelector('.sb-title') as HTMLElement).textContent,
      tile: (r.querySelector('.avatar') as HTMLElement).className,
    })),
  })));

  await p.locator('.lens-bar .lens', { hasText: 'Spaces' }).click();
  await sleep(500);
  // the Switchboard is folded to tiles while a Pane is open
  if (!(await p.locator('.sb-lenses').count())) await p.locator('.sb-fold').click();
  await lens('Spaces');
  await sleep(600);
  const spaces = await rowsOf();
  console.log('SPACES', JSON.stringify(spaces, null, 1));
  const sec = (t: string) => spaces.find((g) => g.title?.toLowerCase().startsWith(t));
  assert.ok(sec('groups'), 'Groups section');
  assert.ok(sec('project groups'), 'Project groups section');
  assert.ok(sec('meeting chats'), 'Meeting chats section');
  assert.ok(sec('groups')!.rows.some((r) => r.text!.includes('Piping FST Iso Extraction') && !r.tile.includes('project-tile') && !r.tile.includes('meet-tile')), 'a plain group under Groups');
  assert.ok(sec('groups')!.rows.some((r) => r.text!.includes('Bids desk')), 'a private group someone made is a group');
  assert.ok(sec('project groups')!.rows.some((r) => r.text!.includes('P12513-Iso extraction') && r.tile.includes('project-tile')), 'a project group, with its sheet tile');
  assert.ok(sec('meeting chats')!.rows.some((r) => r.text!.includes('LAN test') && r.tile.includes('meet-tile')), "an instant meeting's chat");
  assert.ok(sec('meeting chats')!.rows.some((r) => r.text!.includes('Pump skid layout')), "a Calendar meeting's thread");
  await p.screenshot({ path: path.join(OUT, 'spacekinds-spaces.png') });

  // a section folds, and says so
  const head = p.locator('button.sb-kind-title', { hasText: 'Meeting chats' });
  await head.click();
  assert.equal(await head.getAttribute('aria-expanded'), 'false');
  assert.equal(await p.locator('.sb-row', { hasText: 'LAN test' }).count(), 0, 'folded away');
  await head.click();

  await lens('Projects');
  await sleep(400);
  console.log('PROJECTS', JSON.stringify(await titles()));
  assert.ok(await p.locator('.sb-row', { hasText: 'P12513-Iso extraction' }).count(), 'the project group is in Projects too');
  assert.equal(await p.locator('.sb-row', { hasText: 'Piping FST Iso Extraction' }).count(), 0);
  await lens('All');
  await sleep(400);
  console.log('ALL', JSON.stringify(await titles()));

  // the header and the first card, per kind
  const open = async (name: string) => {
    await p.locator('.sb-row', { hasText: name }).first().click();
    await sleep(700);
    const chip = await p.locator('.pane .kind-chip, .kind-chip').first().innerText();
    const card = await p.locator('.tl-start-text').first().innerText();
    const label = await p.locator('.sb-row', { hasText: name }).first().evaluate((el) => el.textContent);
    console.log(`OPEN ${name}\n  chip: ${chip}\n  row: ${label}\n  card: ${card.replace(/\n/g, ' | ')}`);
    return { chip: chip.replace(/\s+/g, ' ').toLowerCase(), card };
  };
  let o = await open('Piping FST Iso Extraction');
  assert.equal(o.chip, 'group'); assert.match(o.card, /An open group/);
  o = await open('P12513-Iso extraction');
  assert.match(o.chip, /project group · p12513/); assert.match(o.card, /A project group for P12513/);
  o = await open('LAN test');
  assert.equal(o.chip, 'meeting chat'); assert.match(o.card, /A meeting’s chat/);
  o = await open('Bids desk');
  assert.equal(o.chip, 'group'); assert.match(o.card, /A private group/);

  // the New Space dialog says where it will land
  await lens('Spaces');
  await p.locator('.sb-head .icon-btn.accent').click();
  await p.locator('#sp-name').fill('Site queries');
  assert.match(await p.locator('#sp-kind-hint').innerText(), /^Group: it will appear under Spaces › Groups/);
  await p.locator('#sp-name').fill('Piping P-12513');
  assert.match(await p.locator('#sp-kind-hint').innerText(), /^Project group for P-12513/);
  await p.keyboard.press('Escape');

  console.log('SPACEKINDS E2E PASSED');
} finally {
  await a.app.close().catch(() => {});
  owner.close?.();
  await hub.stop?.();
}
process.exit(0);
