// What Automations leave on a message, at a phone's width. The phone and web apps draw the same
// screens as the desktop app (they load its renderer), so this is their check too: the tag and the
// mark show and wrap inside a 390 px screen, a tap opens the rule's run log, an office-wide rule's
// mark is not a button and says where its log is, and a saved rule that can no longer be saved as
// it stands is marked "Needs fixing" in the rule list with what to do.
import assert from 'node:assert/strict';
import { startOffice, launch, shot, sleep } from './harness.mts';

const { owner, hub } = await startOffice('flowmarks-phone');
const { app, page } = await launch('priya', 'Priya Raman', { width: 390, height: 844 });
try {
  const win = await app.browserWindow(page);
  await win.evaluate((w: any) => w.setSize(390, 844));
  await page.setViewportSize({ width: 390, height: 844 });
  const users = (await owner.request('directory.list')).users;
  const priya = users.find((u: any) => u.account.endsWith('priya'))!;
  const space = await owner.request('conv.create', { kind: 'space', name: 'P-12 Site', members: [priya.id] });
  const log = await owner.request('conv.create', { kind: 'space', name: 'Site log', members: [priya.id] });
  const words = (pattern: string) => ({ id: 't1', kind: 'message.matched', mode: 'keywords', pattern });
  // a rule of this conversation with many steps (a long mark), and an office-wide rule
  const many = await owner.request('flow.save', { convId: space.id, name: 'Crane bookings', graph: { trigger: words('crane'), conditions: [], actions: [
    { id: 'a1', kind: 'notify', to: [{ kind: 'role', id: 'owner' }], text: 'Crane: {{message.text}}' },
    { id: 'a2', kind: 'post', convId: log.id, text: 'Crane asked for by {{author.name}}' },
    { id: 'a3', kind: 'post', convId: null, text: 'Logged.' },
    { id: 'a4', kind: 'task', mode: 'reminder', to: [{ kind: 'role', id: 'owner' }], text: 'Confirm the crane', dueInMinutes: 60 },
    { id: 'a5', kind: 'task', mode: 'todo', to: [{ kind: 'role', id: 'owner' }], text: '', dueInMinutes: 0 },
    { id: 'a6', kind: 'tag', tag: 'crane' }] } });
  await owner.request('flow.save', { convId: null, name: 'Office: permits', graph: { trigger: words('permit'), conditions: [], actions: [{ id: 'a1', kind: 'tag', tag: 'permit' }] } });

  await page.locator('.lens-dock').getByRole('button', { name: /Switchboard/ }).click();
  await page.locator('.sb-row', { hasText: 'P-12 Site' }).click();
  const say = async (text: string) => {
    await page.evaluate(({ id, text }) => (window as any).dex.request('msg.send', { convId: id, body: text, clientId: `c${Math.random()}` }), { id: space.id, text });
    const msg = page.locator('.msg', { hasText: text });
    await msg.locator('.auto-run').waitFor({ timeout: 20000 });
    return msg;
  };

  // the long mark: every step named, wrapped inside the screen
  const crane = await say('Need the crane at grid C tomorrow');
  const mark = crane.locator('button.auto-run');
  assert.equal((await mark.textContent())!.trim(), 'People notified · Posted in another Space · Posted here · Reminder set · Kept as a To do · Tagged #crane');
  await mark.scrollIntoViewIfNeeded();
  assert.equal((await crane.locator('.auto-tag').textContent())!.trim(), '#crane');
  const box = (await mark.boundingBox())!;
  assert.ok(box.x >= 0 && box.x + box.width <= 390, `the mark stays inside a 390 px screen (${Math.round(box.x)} to ${Math.round(box.x + box.width)})`);
  assert.ok(box.height > 20, 'it wraps onto more lines instead of running off the edge');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'the page does not scroll sideways');
  await shot(page, 'flowmarks-phone-01-long-mark');

  // an office-wide rule: its mark is not a button (it is not one of this conversation's rules), names
  // nothing to someone who is not an administrator, and says where its log is
  const permit = await say('Hot work permit for bay 2');
  const office = permit.locator('.auto-run');
  assert.equal(await office.evaluate((el) => el.tagName), 'SPAN');
  assert.equal((await office.textContent())!.trim(), 'Tagged #permit');
  assert.equal(await office.getAttribute('title'), 'An office-wide automation\nAdministrators see its run log in the Control room, under Automations');
  assert.ok(!(await permit.innerHTML()).includes('Office: permits'), 'the office-wide rule\'s name is not sent to a member');
  await office.click();
  await sleep(400);
  assert.equal(await page.getByRole('dialog', { name: 'Automations' }).count(), 0, 'tapping it opens nothing');
  // an administrator is sent the rule's name
  assert.equal((await owner.request('msg.list', { convId: space.id }) as any).messages?.find?.((m: any) => m.body.includes('permit'))?.auto?.runs[0].name ?? (await owner.request('msg.get', { messageId: (await page.evaluate(async (id) => { const l = await (window as any).dex.request('msg.list', { convId: id }); return (Array.isArray(l) ? l : l.messages).find((m: any) => m.body.includes('permit')).id; }, space.id)) })).auto?.runs[0].name, 'Office: permits');

  // a tap on a conversation rule's mark opens that rule, with its run log
  await mark.click();
  const sheet = page.getByRole('dialog', { name: 'Automations' });
  await sheet.waitFor();
  await sheet.getByRole('tab', { name: /Crane bookings/, selected: true }).waitFor();
  assert.equal(await sheet.locator('.fl-tab-fix').count(), 0, 'a rule that is in order carries no warning');
  await shot(page, 'flowmarks-phone-02-run-log');
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached' });

  // rules from before the checks existed: two that share a name, and one that uses a value nothing gives.
  // They are put in the store as an older hub would have left them, since the hub now refuses to save them.
  const now = Date.now();
  const put = hub.store.db.prepare('INSERT INTO flows (id, conv_id, owner_id, name, enabled, version, graph, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, 1, 1, ?, ?, ?, ?)');
  const me = owner.session!.me.id;
  put.run('01OLDRULE0000000000000000A', space.id, me, 'crane bookings', JSON.stringify(many.graph), now + 1, now + 1, me);
  put.run('01OLDRULE0000000000000000B', space.id, me, 'Title to the log', JSON.stringify({ trigger: { id: 't1', kind: 'file.added', types: ['pdf'] }, conditions: [], actions: [{ id: 'a1', kind: 'post', convId: null, text: 'Issued: {{file.title}}' }] }), now + 2, now + 2, me);
  await mark.click();
  await sheet.waitFor();
  const tab = (name: RegExp) => sheet.getByRole('tab', { name });
  await tab(/Title to the log/).waitFor();
  assert.equal(await sheet.locator('.fl-tab-fix').count(), 3, 'both rules that share a name, and the one that cannot work');
  assert.ok((await sheet.locator('.fl-tab-fix').allInnerTexts()).every((t) => t.trim() === 'Needs fixing'));
  const fixOf = async (name: RegExp) => (await tab(name).locator('.fl-tab-fix').first().getAttribute('title'))!;
  const twinSays = await fixOf(/^A-01/);
  assert.match(twinSays, /^Another rule here is also called “Crane bookings”\. Open one of them and give it a name that says what it does\./);
  assert.match(twinSays, /It keeps running as it is until you change it; it cannot be saved or turned on again until this is fixed\.$/);
  const brokenSays = await fixOf(/Title to the log/);
  assert.match(brokenSays, /^One part of this rule cannot work: \{\{file\.title\}\} is empty unless a “Read the PDF title block” step comes before this one\./);
  // opening it says the same in the rule itself, and the way out works: fixing it takes the warning away
  await tab(/Title to the log/).click();
  await sheet.locator('.fl-issues').first().waitFor();
  assert.match(await sheet.getByRole('region', { name: 'What is missing' }).innerText(), /Needs fixing[\s\S]*Ask its owner, a moderator or an administrator to change it\.[\s\S]*\{\{file\.title\}\} is empty unless/i);
  await shot(page, 'flowmarks-phone-03-needs-fixing');
  await owner.request('flow.save', { id: '01OLDRULE0000000000000000A', convId: space.id, name: 'Crane bookings (night shift)', version: 1, graph: many.graph });
  await owner.request('flow.save', { id: '01OLDRULE0000000000000000B', convId: space.id, name: 'Title to the log', version: 1, graph: { trigger: { id: 't1', kind: 'file.added', types: ['pdf'] }, conditions: [], actions: [{ id: 'a0', kind: 'extract' }, { id: 'a1', kind: 'post', convId: null, text: 'Issued: {{file.title}}' }] } });
  await sheet.locator('.fl-tab-fix').first().waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await sheet.locator('.fl-tab-fix').count(), 0);
  console.log('FLOWMARKS PHONE E2E PASSED');
} catch (e) { await shot(page, 'flowmarks-phone-FAIL'); throw e; } finally { await app.close(); owner.disconnect(); await hub.stop(); }
