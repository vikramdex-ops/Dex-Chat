// Nib and Dexterity One in the real app (docs/ONE-DAYLOG.md, "The bridge"): the late ask and One's tasks in the tray,
// leave asked from Nib's form, the lead's Approve in the tray, the leave note that follows One's approval, the refusal
// when an approved leave is cancelled here, who's in from One's attendance and One's tab on the register.
// Needs a Dexterity One to talk to: DEX_E2E_ONE="<url>|<token>" with people priya@, ravi@ (Priya's lead) and
// owner@dexterity.example (final approver), Priya late today. Without it the script prints SKIPPED and tests nothing.
import assert from 'node:assert/strict';
import path from 'node:path';
import { startOffice, launch, sleep, OUT } from './harness.mts';

const [oneUrl, oneToken] = (process.env.DEX_E2E_ONE ?? '').split('|');
if (!oneUrl || !oneToken) { console.log('NIBONE E2E SKIPPED: DEX_E2E_ONE is not set, nothing was tested.'); process.exit(0); }
const snap = (page: any, name: string) => page.screenshot({ path: path.join(OUT, `nibone-${name}.png`) });
// open Nib's tray on its home view: late in the day it opens on a prompt (who gave you work, the wrap-up) instead
const openTray = async (page: any) => { await page.locator('.nib-btn').click(); await page.locator('.nib-tray').waitFor(); await sleep(400); const back = page.getByRole('button', { name: 'Back to Nib' }); if (await back.count()) await back.click(); };
const day = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const { hub, owner } = await startOffice('nibone');
const apps: any[] = [];
let P: any, R: any;
try {
  const p = await launch('priya', 'Priya Raman', { width: 1440, height: 900 });
  const r = await launch('ravi', 'Ravi Lead', { width: 1440, height: 900 });
  apps.push(p.app, r.app); P = p.page; R = r.page;
  const dir = (await owner.request('directory.list')).users;
  const id = (u: string) => dir.find((x: any) => x.account.endsWith(`\\${u}`) && x.role !== 'bot')?.id as string;
  const ids = { priya: id('priya'), ravi: id('ravi'), owner: owner.session!.me.id };
  // ravi has no email in the Directory: he is not linked by it, and links himself by signing in to One (step 3)
  for (const [k, uid] of Object.entries(ids)) await owner.request('admin.org.setProfile', { userId: uid, email: k === 'ravi' ? '' : `${k}@dexterity.example` });
  await owner.request('admin.nib.set', { givers: [{ userId: ids.ravi, kind: 'area', scope: 'Area 4' }], managers: [ids.ravi], workdays: [0, 1, 2, 3, 4, 5, 6], projects: [], startPromptAt: '09:45', wrapAt: '18:00', digestAt: '19:00', followUpAt: '21:00', nudgeLimit: 3 });
  await owner.request('admin.one.set', { settings: JSON.stringify({ one: { url: oneUrl, token: oneToken } }) });
  for (const pg of [P, R]) { await pg.reload(); await pg.locator('.frame').waitFor(); }

  // 1. Priya's tray: One's ask for the late arrival, her tasks and the running timer
  await openTray(P);
  await P.locator('.nib-tray .nib-one-box').waitFor({ timeout: 15000 });
  await P.locator('.nib-one-ask').waitFor({ timeout: 15000 }).catch(async (e: Error) => { console.log('tray without the ask:', (await P.locator('.nib-one-box').textContent()) ?? ''); throw e; });
  console.log('tray:', ((await P.locator('.nib-one-box').textContent()) ?? '').replace(/\s+/g, ' ').slice(0, 400));
  await snap(P, '01-tray');

  // 1b. the permission form: kind, day, minutes or the time of leaving, reason; One's limits said before sending, One's refusal in its words
  const box = P.locator('.nib-tray .nib-one-box');
  await box.getByRole('button', { name: /Ask for a permission/ }).click();
  const form = box.locator('.nib-one-form');
  await form.waitFor();
  assert.equal(await form.getByLabel('Kind of permission').inputValue(), 'late', 'One flagged a late arrival: the form starts there');
  assert.equal(await form.getByLabel('Minutes late').count(), 0, 'One has the punch: no minutes asked for a late arrival');
  assert.match((await form.locator('.nib-one-rule').textContent()) ?? '', /A permission covers 1 to 60 minutes, for a day within a week of today/);
  await form.getByLabel('Kind of permission').selectOption('early');
  const send = form.getByRole('button', { name: 'Send to One' });
  console.log('permission form:', ((await form.locator('.nib-one-rule').textContent()) ?? '').trim(), '| leaving-at field:', await form.getByLabel('Leaving at').count());
  await form.getByLabel('Reason for the permission').fill('Dentist');
  assert.ok(await send.isDisabled(), 'leaving early needs the minutes');
  await form.getByLabel('Minutes early').fill('90');
  assert.ok(await send.isDisabled());
  assert.match((await form.locator('.nib-one-rule').textContent()) ?? '', /90 minutes is outside that: Dexterity One would refuse it/);
  await snap(P, '01b-permission-over');
  if (await form.getByLabel('Leaving at').count()) {
    const out = ((await form.locator('.nib-one-rule').textContent()) ?? '').match(/Your day ends at (\d\d):(\d\d)/)!;
    const at = Number(out[1]) * 60 + Number(out[2]) - 25;
    await form.getByLabel('Leaving at').fill(`${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`);
    assert.equal(await form.getByLabel('Minutes early').inputValue(), '25', 'the minutes are worked out from the time of leaving');
  }
  await form.getByLabel('Minutes early').fill('30');
  await form.getByLabel('Day of the permission').fill(day(9));
  assert.ok(await send.isDisabled(), 'a day more than a week away is not sent');
  await form.getByLabel('Day of the permission').fill(day(0));
  await snap(P, '01c-permission-ok');
  await send.click();
  await form.waitFor({ state: 'detached', timeout: 15000 });
  await box.locator('.nib-one-list li', { hasText: /PENDING/ }).first().waitFor({ timeout: 15000 });
  console.log('requests:', ((await box.locator('.nib-one-list').first().textContent()) ?? '').replace(/\s+/g, ' ').slice(0, 200));
  // the same again: One refuses, and its words are shown
  await box.getByRole('button', { name: /Ask for a permission/ }).click();
  await form.getByLabel('Kind of permission').selectOption('early');
  await form.getByLabel('Minutes early').fill('30');
  await form.getByLabel('Reason for the permission').fill('Dentist again');
  await send.click();
  await P.getByText(/Dexterity One: you already asked for this/).first().waitFor({ timeout: 15000 });
  await snap(P, '01d-permission-refused');
  await form.getByRole('button', { name: 'Cancel' }).click();

  // 1e. the wrap-up's switch for the daily log is the app's own toggle: a click on the row and Space both turn it
  await P.getByRole('button', { name: 'Wrap up and send' }).click();
  const sw = P.getByRole('switch', { name: 'Also put my sheet in my daily log in Dexterity One' });
  await sw.waitFor({ timeout: 15000 });
  assert.equal(await P.locator('.nib-tray input[type="checkbox"]').count(), 0, 'no browser tick box');
  assert.equal(await sw.getAttribute('aria-checked'), 'true');
  await P.getByText('Also put my sheet in my daily log in Dexterity One').click();
  await P.waitForFunction(() => document.querySelector('.nib-tray [role="switch"]')?.getAttribute('aria-checked') === 'false');
  assert.equal((await P.evaluate(() => window.dex.request('nib.me'))).one?.on, false);
  await snap(P, '01e-switch-off');
  await sw.focus();
  await P.keyboard.press('Space');
  await P.waitForFunction(() => document.querySelector('.nib-tray [role="switch"]')?.getAttribute('aria-checked') === 'true');
  assert.equal((await P.evaluate(() => window.dex.request('nib.me'))).one?.on, true);
  await P.getByRole('button', { name: 'Back to Nib' }).click();

  // 2. leave asked from Nib's form goes to One
  let d1 = day(1), n = 1; while (new Date(`${d1}T12:00:00`).getDay() === 0) d1 = day(++n);
  await P.locator('.nib-skill', { hasText: 'Going on leave' }).click();
  await P.locator('.nib-leave').waitFor();
  if (n === 1) await P.locator('.nib-leave').getByRole('button', { name: /^Tomorrow/ }).click();
  await P.getByLabel('Reason for the leave').fill('Family function');
  await snap(P, '02-leave-form');
  if (n === 1) {
    await P.getByRole('button', { name: 'Ask in Dexterity One' }).click();
    await P.getByText('Asked for in Dexterity One. Leave is approved there.').waitFor({ timeout: 15000 });
    await snap(P, '03-asked');
    await P.locator('.nib-leave .btn.primary').click();
  } else await P.evaluate((d: string) => window.dex.request('nib.leave', { kind: 'annual', from: d, to: d, reason: 'Family function' }), d1);
  assert.equal((await P.evaluate(() => window.dex.request('nib.me'))).leave, null, 'nothing noted until One approves');

  // 3. Ravi's tray: waiting for him, Approve
  await openTray(R);
  // not linked: nothing of anyone's, only the one step. A wrong password is refused by One, in its words; the right one links
  const linkBox = R.locator('.nib-tray .nib-one-link');
  await linkBox.waitFor({ timeout: 15000 });
  assert.match((await linkBox.textContent()) ?? '', /Link your Dexterity One account/);
  assert.equal(await R.locator('.nib-tray .nib-one-wait').count(), 0);
  await snap(R, '03b-link');
  // not linked, he can still say he is away: noted in Connect, and the answer says it is in Connect only
  await R.locator('.nib-skill', { hasText: 'Going on leave' }).click();
  await R.locator('.nib-leave').waitFor();
  await R.locator('.nib-leave').getByRole('button', { name: /^Tomorrow/ }).click();
  assert.equal(await R.getByLabel('Reason for the leave').count(), 0, 'the plain Nib form: nothing is asked of One for him');
  await R.locator('.nib-leave').getByRole('button', { name: 'Do it' }).click();
  const unlinkedMsg = R.getByText('You are not linked to a Dexterity One account yet, so this is noted in Connect only. Link it in Nib (Dexterity One) and apply for the leave there.');
  await unlinkedMsg.waitFor({ timeout: 15000 });
  console.log('leave, not linked:', ((await R.locator('.nib-leave').textContent()) ?? '').replace(/\s+/g, ' ').slice(0, 260));
  assert.match((await R.locator('.nib-leave .nib-line').first().textContent()) ?? '', /^Noted in Connect only\.$/);
  assert.doesNotMatch((await R.locator('.nib-leave').textContent()) ?? '', /one-unlinked|Enjoy the time off/, 'the reason code itself is not shown as a line');
  await snap(R, '03c-leave-unlinked');
  const mine = (await R.evaluate(() => window.dex.request('nib.me'))).leave!;
  assert.equal(mine.from, day(1));
  await R.evaluate((id: string) => window.dex.request('nib.leave.cancel', { id }), mine.id);
  await R.reload(); await R.locator('.frame').waitFor();
  await openTray(R);
  await linkBox.waitFor({ timeout: 15000 });
  await linkBox.getByLabel('Dexterity One email').fill('ravi@dexterity.example');
  await linkBox.getByLabel('Dexterity One password').fill('not-his-password');
  await linkBox.getByRole('button', { name: 'Link' }).click();
  await R.getByText(/wrong email or password/).first().waitFor({ timeout: 15000 });
  assert.equal(await linkBox.getByLabel('Dexterity One password').inputValue(), '', 'the password field is emptied');
  await linkBox.getByLabel('Dexterity One password').fill(process.env.DEX_E2E_ONE_PW ?? '');
  await linkBox.getByRole('button', { name: 'Link' }).click();
  const wait = R.locator('.nib-tray .nib-one-wait');
  await wait.waitFor({ timeout: 15000 });
  console.log('waiting:', ((await wait.textContent()) ?? '').replace(/\s+/g, ' '));
  assert.match((await wait.textContent()) ?? '', /Priya Raman.*Casual leave/);
  await snap(R, '04-waiting');
  const leaveRow = wait.locator('li', { hasText: 'Casual leave' });
  await leaveRow.getByRole('button', { name: 'Approve' }).click();
  await leaveRow.waitFor({ state: 'detached', timeout: 15000 });
  // the final approver, from Connect too
  const req = (await owner.request('nib.one.day')).day!.approvals.find((x) => x.kind === 'leave')!;
  assert.equal(req.status, 'Lead approved');
  await owner.request('nib.one.decide', { kind: 'leave', id: req.id, action: 'approve' });

  // 4. the note followed One's approval; cancelling it here is One's to allow
  const me = await P.evaluate(() => window.dex.request('nib.me'));
  assert.equal(me.leave?.from, d1);
  await P.reload(); await P.locator('.frame').waitFor();
  await openTray(P);
  await P.locator('.nib-tray').waitFor();
  await P.locator('.nib-skill', { hasText: 'Going on leave' }).click();
  await P.getByText(/You have leave noted/).waitFor();
  await P.locator('.nib-leave .btn.danger').click();
  await P.getByText(/you can only cancel your own requests before the final decision/).first().waitFor({ timeout: 15000 });
  await snap(P, '05-cancel-refused');
  assert.equal((await P.evaluate(() => window.dex.request('nib.me'))).leave?.from, d1, 'still noted');

  // 5. who's in: One's attendance
  const office = await R.evaluate(() => window.dex.request('nib.one.office'));
  console.log('office:', JSON.stringify(office.people));
  await R.locator('.nib-skill', { hasText: 'Who’s in' }).click();
  const sec = R.locator('.nib-sec', { hasText: 'Dexterity One’s attendance' });
  await sec.waitFor({ timeout: 15000 });
  console.log('who’s in:', ((await sec.textContent()) ?? '').replace(/\s+/g, ' '));
  await snap(R, '06-whos-in');

  // 6. the register: One's tab
  await hub.nib.oneSync(true);
  (hub.nib as any).sendRegister(day(0), hub.nib.now(), false);
  await R.keyboard.press('Escape');
  await R.getByRole('button', { name: /^Direct/ }).first().click();
  await R.locator('.sb-nib').click();
  const reg = R.locator('.nib-card.k-register').last();
  await reg.waitFor({ timeout: 15000 });
  await reg.locator('[role="tab"]', { hasText: 'Dexterity One' }).click();
  const rows = reg.locator('.nib-one-box');
  await rows.waitFor();
  console.log('register:', ((await rows.textContent()) ?? '').replace(/\s+/g, ' '));
  assert.match((await rows.textContent()) ?? '', /Priya Raman.*done.*open/);
  // the tasks by name, and the same task already on Priya's day sheet (from One, not typed)
  assert.match((await rows.textContent()) ?? '', /Check ISO-1001 rev B/);
  const sheet = (await P.evaluate(() => window.dex.request('nib.me'))).items;
  console.log('sheet:', JSON.stringify(sheet.map((x: { activity: string; source: string; status: string }) => [x.activity, x.source, x.status])));
  assert.ok(sheet.some((x: { activity: string; source: string }) => x.source === 'one' && x.activity === 'Check ISO-1001 rev B'));
  await rows.evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'center' }));
  await sleep(300);
  await snap(R, '07-register');

  // the management takes the leave off in One: the note goes
  await owner.request('nib.one.cancel', { id: req.id });
  assert.equal((await P.evaluate(() => window.dex.request('nib.me'))).leave, null);

  // 7. the Control room: cancellations held, and a replaced One. Needs One's database, to do what only One can (DEX_E2E_ONE_DB)
  if (process.env.DEX_E2E_ONE_DB) {
    const { DatabaseSync } = await import('node:sqlite');
    const oneDb = () => new DatabaseSync(process.env.DEX_E2E_ONE_DB!, { timeout: 20000 } as never);
    // four leaves of Priya's, approved in One through both approvers
    const days: string[] = [];
    for (let k = 10; days.length < 4; k++) if (new Date(`${day(k)}T12:00:00`).getDay() !== 0) days.push(day(k));
    for (const d of days) await P.evaluate((x: string) => window.dex.request('nib.leave', { viaOne: true, kind: 'annual', from: x, to: x, reason: 'Site visit' }), d);
    for (const a of (await R.evaluate(() => window.dex.request('nib.one.day'))).day!.approvals) if (a.kind === 'leave') await R.evaluate((id: number) => window.dex.request('nib.one.decide', { kind: 'leave', id, action: 'approve' }), a.id);
    for (const a of (await owner.request('nib.one.day')).day!.approvals) if (a.kind === 'leave') await owner.request('nib.one.decide', { kind: 'leave', id: a.id, action: 'approve' });
    await hub.nib.oneSync(true);
    const notes = () => (hub.store.db.prepare('SELECT COUNT(*) AS n FROM nib_leave WHERE user_id = ? AND cancelled = 0').get(ids.priya) as { n: number }).n;
    assert.equal(notes(), 4, 'four leave notes follow One');
    // One loses all four at once (deleted in its database, as a cancellation there does)
    let db = oneDb();
    const gone = db.prepare("DELETE FROM leaves WHERE user_id = (SELECT id FROM users WHERE email = 'priya@dexterity.example')").run();
    db.close();
    assert.equal(Number(gone.changes), 4);
    await hub.nib.oneSync(true);
    assert.equal(notes(), 4, 'held: nothing was taken off');
    await owner.request('admin.setRole', { userId: ids.ravi, role: 'admin' });
    let nativeDialogs = 0;
    R.on('dialog', (dlg: any) => { nativeDialogs++; void dlg.dismiss(); });   // the app asks in its own dialog, never the browser's
    await R.reload(); await R.locator('.frame').waitFor();
    await R.locator('.me-btn').click();
    await R.getByRole('menuitem', { name: /Control room/ }).click();
    await R.getByRole('button', { name: /^Integrations/ }).click();
    const panel = R.locator('section[aria-labelledby="one-admin-h"]');
    await panel.waitFor({ timeout: 15000 });
    await panel.evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'center' }));
    const held = panel.locator('.chip.warn', { hasText: 'leave notes off at once' });
    await held.waitFor({ timeout: 15000 });
    console.log('control room, held:', ((await held.textContent()) ?? '').replace(/\s+/g, ' '));
    assert.match((await held.textContent()) ?? '', /would take 4 of 4 leave notes off at once.*They are held: nothing was changed/);
    assert.match((await panel.textContent()) ?? '', /3 people linked to their Dexterity One account/);
    await snap(R, '08-held');
    await held.getByRole('button', { name: /let them through/ }).click();
    // the app's own question: the safe button has the focus, Escape keeps things as they are, the red button does it
    const ask = R.getByRole('dialog', { name: 'Let these cancellations through?' });
    await ask.waitFor({ timeout: 10000 });
    assert.equal(await R.evaluate(() => document.activeElement?.textContent), 'Keep them held');
    await snap(R, '08b-held-confirm');
    await R.keyboard.press('Escape');
    await ask.waitFor({ state: 'detached' });
    assert.equal(notes(), 4, 'kept held');
    await held.getByRole('button', { name: /let them through/ }).click();
    await ask.getByRole('button', { name: 'Let them through' }).click();
    await held.waitFor({ state: 'detached', timeout: 20000 });
    await hub.nib.oneSync(true);
    assert.equal(notes(), 0, 'let through by the administrator: the four notes are off');

    // One's database is replaced: another office id answers at the same address
    db = oneDb();
    db.prepare("UPDATE settings SET value = 'e2e0e2e0e2e0e2e0e2e0e2e0' WHERE key = 'connect_office_id'").run();
    db.close();
    hub.nib.setClock(Date.now() + 11 * 60_000);
    await hub.nib.oneSync(true);
    const far = await P.evaluate(() => window.dex.request('nib.one.day'));
    assert.equal(far.day, null);
    assert.match(far.error ?? '', /not the Dexterity One this office was linked to/);
    await R.getByRole('button', { name: /^Policies/ }).click();
    await R.getByRole('button', { name: /^Integrations/ }).click();
    await panel.evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'center' }));
    const foreign = panel.locator('.chip.warn', { hasText: 'is not the Dexterity One this office was linked to' });
    await foreign.waitFor({ timeout: 15000 });
    console.log('control room, another One:', ((await foreign.textContent()) ?? '').replace(/\s+/g, ' '));
    await snap(R, '09-foreign');
    await foreign.getByRole('button', { name: 'This is our Dexterity One now' }).click();
    const take = R.getByRole('dialog', { name: 'Take this server as the office’s Dexterity One?' });
    await take.waitFor({ timeout: 10000 });
    assert.equal(await R.evaluate(() => document.activeElement?.textContent), 'Not yet');
    await snap(R, '09b-adopt-confirm');
    await take.getByRole('button', { name: 'Take it over' }).click();
    await foreign.waitFor({ state: 'detached', timeout: 20000 });
    await hub.nib.oneSync(true);
    assert.ok((await P.evaluate(() => window.dex.request('nib.one.day'))).day, 'Priya is linked again by her email and reads her day');
    assert.match((await panel.textContent()) ?? '', /2 people linked to their Dexterity One account/);   // ravi (no Directory email) signs in again
    await snap(R, '10-adopted');
    assert.equal(nativeDialogs, 0, 'no browser confirm was shown');
    hub.nib.setClock(null);
  } else console.log('Control room hold and take-over: SKIPPED (DEX_E2E_ONE_DB is not set)');

  // 8. One goes away (its process is stopped): a linked person's leave is noted in Connect, and the answer says so
  if (process.env.DEX_E2E_ONE_PID) {
    assert.equal((await P.evaluate(() => window.dex.request('nib.me'))).one?.mine, true);
    process.kill(Number(process.env.DEX_E2E_ONE_PID));
    await sleep(1500);
    await P.reload(); await P.locator('.frame').waitFor();
    await openTray(P);
    await P.locator('.nib-tray').waitFor();
    await P.locator('.nib-skill', { hasText: 'Going on leave' }).click();
    await P.locator('.nib-leave').waitFor();
    await P.locator('.nib-leave').getByRole('button', { name: /^Tomorrow/ }).click();
    await P.getByLabel('Reason for the leave').fill('Family function');
    await P.locator('.nib-leave').getByRole('button', { name: 'Ask in Dexterity One' }).click();
    const awayMsg = P.getByText('Dexterity One did not answer, so this is noted in Connect only. Apply for it in Dexterity One too when it is back; this note then follows it.');
    await awayMsg.waitFor({ timeout: 40000 });
    console.log('leave, One away:', ((await P.locator('.nib-leave').textContent()) ?? '').replace(/\s+/g, ' ').slice(0, 260));
    assert.doesNotMatch((await P.locator('.nib-leave').textContent()) ?? '', /token|one-away|Asked for in Dexterity One|Enjoy the time off/);
    assert.match((await P.locator('.nib-leave .nib-line').first().textContent()) ?? '', /^Noted in Connect only\.$/);
    assert.equal((await P.evaluate(() => window.dex.request('nib.me'))).leave?.from, day(1), 'noted in Connect');
    await snap(P, '11-leave-one-away');
  } else console.log('Leave with One away: SKIPPED (DEX_E2E_ONE_PID is not set)');
  console.log('NIBONE E2E PASSED');
} catch (e) {
  for (const [pg, nm] of [[P, 'priya'], [R, 'ravi']] as const) if (pg) await snap(pg, `FAIL-${nm}`).catch(() => {});
  throw e;
} finally {
  for (const a of apps) await a.close().catch(() => {});
  owner.disconnect();
  await hub.stop();
}
