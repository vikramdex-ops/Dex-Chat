// The Help desk sheet's layout: nothing in the queue, the ticket's title block, the counts or the
// timeline wraps a word onto a second line, spills out of its box or runs into the next cell. Checked
// at the app's usual window sizes, narrow, in Hindi and Tamil, with ticket dates weeks old.
import assert from 'node:assert/strict';
import { startOffice, launch, shot, sleep } from './harness.mts';

const { owner, hub } = await startOffice('hdlayout');
const b = await launch('ravi', 'Ravi Kumar', { width: 1665, height: 816 });
const P = b.page;

/** Every place in the open sheet where text wraps, spills or runs over a neighbour. */
const problems = () => P.evaluate(() => {
  const root = document.querySelector('.hd-sheet')!;
  const bad: string[] = [];
  const name = (el: Element) => `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).join('.')}` : ''} "${(el.textContent ?? '').trim().slice(0, 40)}"`;
  // lines of text, counted per text node (a stamp's own box is not a second line)
  const lines = (el: Element) => {
    let most = 0;
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent?.trim()) continue;
      const r = document.createRange(); r.selectNodeContents(n);
      most = Math.max(most, new Set([...r.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size);
    }
    return most;
  };
  // words that must stay on one line
  for (const el of root.querySelectorAll('.hd-stamp, td.ref, .hd-entry-at, .hd-counts dt, .hd-facts dt, .hd-facts dd, .hd-what > span, .hd-when, .seg button')) {
    if (lines(el) > 1) bad.push(`wraps onto ${lines(el)} lines: ${name(el)}`);
  }
  // content wider than its box, unless the box cuts it with an ellipsis or scrolls on purpose
  for (const el of root.querySelectorAll('*')) {
    if (!(el instanceof HTMLElement) || !el.clientWidth || el.scrollWidth <= el.clientWidth + 1) continue;
    const cs = getComputedStyle(el);
    if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') continue;
    if (cs.overflowX === 'hidden' && cs.textOverflow === 'ellipsis' && !el.querySelector('.hd-stamp')) continue;
    bad.push(`spills (${el.scrollWidth} > ${el.clientWidth}): ${name(el)}`);
  }
  // every piece of a table row stays inside its own cell
  for (const td of root.querySelectorAll('.hd-table td')) {
    const c = td.getBoundingClientRect();
    for (const k of td.querySelectorAll('*')) {
      const r = k.getBoundingClientRect();
      if (r.width && (r.left < c.left - 0.5 || r.right > c.right + 0.5)) bad.push(`out of its cell: ${name(k)}`);
    }
  }
  // stamps are never cut by their box
  for (const s of root.querySelectorAll('.hd-stamp')) {
    const p = s.parentElement!.getBoundingClientRect(), r = s.getBoundingClientRect();
    if (r.left < p.left - 0.5 || r.right > p.right + 0.5) bad.push(`stamp cut: ${name(s)}`);
  }
  return [...new Set(bad)];
});

const openDesk = async () => {
  await P.locator('.me-btn').click();
  await P.getByRole('menuitem', { name: /Help desk|हेल्प डेस्क|உதவி மேசை/ }).first().click();
  await P.locator('.hd-table tr').first().waitFor({ timeout: 15000 });
  await P.locator('.hd-queue .seg button, .hd-queue [role="radio"]').first().click();
  await sleep(400);
};
const closeSheet = async () => { await P.keyboard.press('Escape'); await P.locator('.hd-sheet').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {}); };
const failures: string[] = [];
const check = async (label: string, shotName?: string) => {
  const p = await problems();
  if (shotName) await shot(P, shotName);
  console.log(`${p.length ? 'BAD ' : 'ok  '} ${label}${p.length ? `\n     ${p.join('\n     ')}` : ''}`);
  if (p.length) failures.push(`${label}: ${p.length}`);
};

try {
  const users = (await owner.request('directory.list')).users;
  const ravi = users.find((u: any) => u.account.endsWith('ravi'))!;
  await owner.request('admin.help.staff', { userId: ravi.id, on: true });
  await owner.request('admin.policy.set', { assistUnattended: true, assistPrivacy: true } as never);
  // the queue: requests waiting, some with IT, one closed; short and long words
  const asks: Array<[string, string]> = [
    ['Issue with opening PDF drawings from the project share in the viewer', 'software'],
    ['Software Not working', 'software'],
    ['Elevated support on DDS-026 for the plotter driver install', 'other'],
    ['Elevated support on DDS-030', 'other'],
    ['Outlook keeps asking for the password after the update this morning', 'email'],
    ['VPN', 'network'],
    ['Plotter shows a paper error on A1 sheets', 'printing'],
  ];
  const made: any[] = [];
  for (const [summary, category] of asks) made.push(await owner.request('help.create', { summary, category, detail: `${summary}. Since this morning.`, platform: 'win32' } as never).catch(async () => owner.request('help.create', { summary, category: 'other', platform: 'win32' } as never)));
  const req = (n: string, d: unknown) => P.evaluate(([n, d]) => (window as any).dex.request(n, d), [n, d] as const);
  for (const t of made.slice(2, 5)) await req('help.take', { id: t.id });
  await req('help.note', { id: made[1].id, text: 'Tried a restart; the licence window still comes up blank.' });
  await req('help.take', { id: made[6].id });
  await req('help.close', { id: made[6].id });

  for (const [w, h] of [[1665, 816], [1280, 800], [1100, 760], [900, 760]] as const) {
    await P.setViewportSize({ width: w, height: h });
    await openDesk();
    await check(`${w}×${h} queue`, w === 1665 ? 'hdlayout-01-queue' : undefined);
    await P.locator('.hd-table tr', { hasText: 'Software Not working' }).click();
    await P.locator('.hd-ticket h2').waitFor();
    await sleep(300);
    await check(`${w}×${h} ticket open`, `hdlayout-02-ticket-${w}`);
    if (w === 900) { await P.getByRole('button', { name: 'Back to the queue' }).click({ timeout: 5000 }); await P.locator('.hd-table tr').first().waitFor(); }
    await P.getByRole('radio', { name: 'Closed' }).click().catch(() => P.getByRole('button', { name: 'Closed' }).click());
    await sleep(300);
    await check(`${w}×${h} closed tab`);
    await closeSheet();
  }

  // weeks-old requests: the age becomes a date ("NOV 25, 2026"), the widest it gets
  await P.setViewportSize({ width: 1665, height: 816 });
  await P.evaluate(() => { const now = Date.now.bind(Date); Date.now = () => now() + 21 * 864e5; });
  await openDesk();
  await P.locator('.hd-table tr', { hasText: 'Issue with opening' }).click();
  await sleep(300);
  await check('1665×816 dates weeks old', 'hdlayout-03-old-dates');
  await P.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await sleep(200);
  await shot(P, 'hdlayout-03-old-dates-dark');
  await P.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await closeSheet();

  for (const code of ['hi', 'ta']) {
    await P.evaluate((c) => localStorage.setItem('dex.language', c), code);
    await P.reload(); await P.locator('.frame').waitFor(); await sleep(800);
    for (const [w, h] of [[1665, 816], [1100, 760]] as const) {
      await P.setViewportSize({ width: w, height: h });
      await openDesk();
      await P.locator('.hd-table tr').nth(1).click();
      await sleep(300);
      await check(`${code} ${w}×${h} ticket open`, w === 1665 ? `hdlayout-04-${code}` : undefined);
      await closeSheet();
    }
  }
  await P.evaluate(() => localStorage.setItem('dex.language', 'en'));
  assert.deepEqual(failures, [], 'layout problems on the Help desk');
  console.log('HELPDESK LAYOUT E2E PASSED');
} catch (e) { await shot(P, 'hdlayout-FAIL'); throw e; } finally { await b.app.close(); owner.disconnect(); await hub.stop(); }
