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
  await P.locator('.nib-btn').click();
  await P.locator('.nib-tray .nib-one-box').waitFor({ timeout: 15000 });
  await P.locator('.nib-one-ask').waitFor({ timeout: 15000 }).catch(async (e: Error) => { console.log('tray without the ask:', (await P.locator('.nib-one-box').textContent()) ?? ''); throw e; });
  console.log('tray:', ((await P.locator('.nib-one-box').textContent()) ?? '').replace(/\s+/g, ' ').slice(0, 400));
  await snap(P, '01-tray');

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
  await R.locator('.nib-btn').click();
  // not linked: nothing of anyone's, only the one step. A wrong password is refused by One, in its words; the right one links
  const linkBox = R.locator('.nib-tray .nib-one-link');
  await linkBox.waitFor({ timeout: 15000 });
  assert.match((await linkBox.textContent()) ?? '', /Link your Dexterity One account/);
  assert.equal(await R.locator('.nib-tray .nib-one-wait').count(), 0);
  await snap(R, '03b-link');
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
  await wait.getByRole('button', { name: 'Approve' }).click();
  await wait.waitFor({ state: 'detached', timeout: 15000 });
  // the final approver, from Connect too
  const req = (await owner.request('nib.one.day')).day!.approvals[0];
  assert.equal(req.status, 'Lead approved');
  await owner.request('nib.one.decide', { kind: 'leave', id: req.id, action: 'approve' });

  // 4. the note followed One's approval; cancelling it here is One's to allow
  const me = await P.evaluate(() => window.dex.request('nib.me'));
  assert.equal(me.leave?.from, d1);
  await P.reload(); await P.locator('.frame').waitFor();
  await P.locator('.nib-btn').click();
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
  console.log('NIBONE E2E PASSED');
} catch (e) {
  for (const [pg, nm] of [[P, 'priya'], [R, 'ravi']] as const) if (pg) await snap(pg, `FAIL-${nm}`).catch(() => {});
  throw e;
} finally {
  for (const a of apps) await a.close().catch(() => {});
  owner.disconnect();
  await hub.stop();
}
