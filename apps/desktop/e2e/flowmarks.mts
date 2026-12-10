// Automations leave something to see: Priya's rule "a PDF is attached → read its title block → tag
// the message #review" runs on a drawing with a title block, on a real CAD export whose title
// block has no labels the reader knows, and on a scan. Each message shows the tag and the rule that
// ran, with an honest outcome; the mark opens the run log; a rule that cannot work cannot be saved.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, shot, sleep, OUT } from './harness.mts';
import { buildPdf, drawingSheet } from '../../../apps/hub/test/pdfs.ts';

const { owner, hub } = await startOffice('flowmarks');
const { app, page } = await launch('priya', 'Priya Raman');
try {
  const conv = await page.evaluate((ids) => (window as any).dex.request('conv.create', { kind: 'space', name: 'P12513-Iso extraction', members: ids }), [owner.session!.me.id]);
  await page.evaluate((id) => (window as any).dex.request('flow.save', { convId: id, name: 'New PDF → read title block, #review', graph: {
    trigger: { id: 't1', kind: 'file.added', types: ['pdf'] }, conditions: [], actions: [{ id: 'a1', kind: 'extract' }, { id: 'a2', kind: 'tag', tag: 'review' }] } }), conv.id);
  await page.getByRole('button', { name: /^Spaces/ }).first().click();
  await page.locator('.sb-row', { hasText: 'P12513' }).click();

  const post = async (name: string, data: Buffer) => {
    const file = path.join(OUT, name);
    fs.writeFileSync(file, data);
    await page.locator('.dock input[type=file]').setInputFiles([file]);
    await sleep(1500);
    await page.locator('.dock textarea').first().press('Enter');
    const msg = page.locator('.msg', { hasText: name });
    await msg.locator('.auto-run').waitFor({ timeout: 20000 });
    return msg;
  };
  // a drawing with a labelled title block: a plain success
  const good = await post('DDS-JR-GA-101.pdf', buildPdf({ pages: [{ content: drawingSheet({ title: ['GENERAL ARRANGEMENT'], rev: 'C', number: 'DDS-JR-GA-101' }), compress: true }], info: { Title: 'GA-101.dwg' } }));
  assert.equal(await good.locator('.auto-tag').innerText(), '#review');
  assert.equal((await good.locator('.auto-run').textContent())!.trim(), 'Title block read · Tagged #review');
  // the mark names the rule; what each step found is in the run log, for people who may open the rule
  const logOf = async (file: string) => page.evaluate(async ({ id, file }) => { const w = (window as any).dex; const [f] = await w.request('flow.list', { convId: id }); return (await w.request('flow.runs', { id: f.id })).find((r: any) => r.event.includes(file)).steps.map((s: any) => s.note).join(' '); }, { id: conv.id, file });
  assert.match((await good.locator('.auto-run').getAttribute('title'))!, /^Automation “.+” \(A-01\)\nOpen its run log/);
  assert.match(await logOf('DDS-JR-GA-101.pdf'), /title “GENERAL ARRANGEMENT”, revision C, number DDS-JR-GA-101/);
  // given a project number the Space is a project group: the marks stay, and the next run shows there too
  await page.evaluate((id) => (window as any).dex.request('conv.update', { convId: id, project: 'P-12513' }), conv.id);
  await sleep(800);
  assert.equal((await page.evaluate(async (id) => (await (window as any).dex.request('conv.list')).find((c: any) => c.id === id)?.project, conv.id)), 'P-12513');
  assert.equal((await good.locator('.auto-run').textContent())!.trim(), 'Title block read · Tagged #review');
  // a scan: tagged, and marked as having found nothing
  const scan = await post('P12513-scan.pdf', buildPdf({ pages: [{ content: 'q 500 0 0 700 0 0 cm /Im0 Do Q' }] }));
  assert.equal(await scan.locator('.auto-tag').innerText(), '#review');
  assert.equal((await scan.locator('.auto-run.partial').textContent())!.trim(), 'No text layer, title block not read · Tagged #review');
  assert.match(await logOf('P12513-scan.pdf'), /it has no text layer/);
  // a real CAD export from this PC, when there is one (DEX_E2E_PDF): whatever it finds, never a file name
  const real = process.env.DEX_E2E_PDF;
  if (real && fs.existsSync(real)) {
    const m = await post(path.basename(real), fs.readFileSync(real));
    const title = await logOf(path.basename(real));
    console.log(`${path.basename(real)}: ${(await m.locator('.auto-run').textContent())!.trim()} | ${title.split('\n')[0]}`);
    assert.doesNotMatch(title, /title “[^”]*\.(sha|dwg|dgn|i\d\d)”/i);
    // an isometric sheet names itself in a table: the number is the cell under "LINE ID", the revision the one under "REV"
    if (process.env.DEX_E2E_PDF_SAYS) assert.ok(title.includes(process.env.DEX_E2E_PDF_SAYS), title);
  }
  await shot(page, 'flowmarks-01-messages');

  // the owner was told about the scan by the system bot
  const dms = await page.evaluate(async (sys) => {
    const convs = await (window as any).dex.request('conv.list');
    const dm = convs.find((c: any) => c.kind === 'direct' && c.members.includes(sys));
    const l = dm ? await (window as any).dex.request('msg.list', { convId: dm.id }) : [];
    return (Array.isArray(l) ? l : l.messages).map((m: any) => m.body);
  }, hub.system.id);
  assert.ok(dms.some((b: string) => b.includes('ran, but could not read the file') && b.includes('P12513-scan.pdf')), dms.join('\n---\n'));

  // the mark opens that rule's run log
  await scan.locator('.auto-run').click();
  const sheet = page.getByRole('dialog', { name: 'Automations' });
  await sheet.locator('.fl-log-table .chip', { hasText: 'Ran, not everything' }).first().waitFor({ timeout: 10000 });
  assert.match(await sheet.locator('.fl-log-table').innerText(), /○ Could not read P12513-scan\.pdf/);
  assert.equal(await sheet.locator('.fl-says').innerText(), 'When a .pdf file is attached here, read its PDF title block, then tag the message #review.');
  // a test run on the scan says what each step would do
  await sheet.getByLabel('Try it on').selectOption({ label: 'Priya Raman: P12513-scan.pdf' });
  await sheet.getByRole('button', { name: 'Test run' }).click();
  await sheet.locator('.fl-steps .chip', { hasText: 'Would find nothing' }).waitFor({ timeout: 10000 });
  assert.match(await sheet.locator('.fl-steps').innerText(), /Tag the message\s+Would do\s+Would tag the message #review/i);
  await sheet.locator('.fl-test').scrollIntoViewIfNeeded();
  await shot(page, 'flowmarks-02-runlog');

  // a rule that cannot work cannot be saved: the tag is cleared, then a value nothing gives
  await sheet.locator('.fl-node').nth(2).click();
  const tag = sheet.getByLabel('Tag', { exact: true });
  await tag.fill('');
  const save = sheet.getByRole('button', { name: 'Save changes' });
  await sheet.locator('.fl-why').waitFor();
  assert.equal(await save.isDisabled(), true);
  assert.match(await sheet.locator('.fl-why').innerText(), /1 thing to fix before this rule can be saved: A2 · Tag the message: Tag: a tag starts with a letter/);
  await sheet.locator('.fl-why').scrollIntoViewIfNeeded();
  await shot(page, 'flowmarks-03-cannot-save');
  // a rule cannot take the name of another rule here, and a new rule starts with a free name
  await sheet.getByRole('button', { name: 'Undo changes' }).click();
  await sheet.getByLabel('Rule name').fill('Tick → everything');
  await sheet.locator('.fl-why').waitFor({ state: 'detached' });
  await sheet.getByRole('button', { name: 'Undo changes' }).click();
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'detached' });

  // every other kind of step, started by a reaction: the reacted message says what was done
  await page.evaluate(async ({ id, ownerId }) => (window as any).dex.request('flow.save', { convId: id, name: 'Tick → everything', graph: {
    trigger: { id: 't1', kind: 'reaction.added', emoji: '✅' }, conditions: [], actions: [
      { id: 'a1', kind: 'notify', to: [{ kind: 'user', id: ownerId }], text: '{{actor.name}} approved: {{message.text}}' },
      { id: 'a2', kind: 'post', convId: null, text: 'Approved by {{actor.name}}' },
      { id: 'a3', kind: 'task', mode: 'reminder', to: [{ kind: 'role', id: 'actor' }], text: 'Issue it', dueInMinutes: 60 },
      { id: 'a4', kind: 'task', mode: 'todo', to: [{ kind: 'role', id: 'owner' }], text: '', dueInMinutes: 0 },
      { id: 'a5', kind: 'tag', tag: 'approved' }] } }), { id: conv.id, ownerId: owner.session!.me.id });
  await page.locator('.dock textarea').first().fill('Lot 12 ready for issue');
  await page.locator('.dock textarea').first().press('Enter');
  const lot = page.locator('.msg', { hasText: 'Lot 12 ready for issue' });
  await lot.waitFor();
  const lotId = await page.evaluate(async (id) => { const l = await (window as any).dex.request('msg.list', { convId: id }); return (Array.isArray(l) ? l : l.messages).find((m: any) => m.body === 'Lot 12 ready for issue').id; }, conv.id);
  await page.evaluate((id) => (window as any).dex.request('msg.react', { messageId: id, emoji: '✅', on: true }), lotId);
  await lot.locator('.auto-run').waitFor({ timeout: 20000 });
  assert.match((await lot.locator('.auto-run').textContent())!, /^People notified · Posted here · Reminder set · Kept as a To do · Tagged #approved$/);
  assert.equal(await lot.locator('.auto-tag').innerText(), '#approved');
  await page.locator('.msg', { hasText: 'Approved by Priya Raman' }).waitFor({ timeout: 10000 });
  await lot.scrollIntoViewIfNeeded();
  await shot(page, 'flowmarks-04-reaction-steps');

  // the name of a rule here cannot be reused; a drafted rule with a missing tag cannot be approved
  await lot.locator('.auto-run').click();
  await sheet.waitFor();
  await sheet.getByRole('tab', { name: /Tick → everything/ }).waitFor();
  await sheet.getByRole('button', { name: 'New rule' }).click();
  await sheet.getByLabel('Rule name').fill('tick → everything');
  assert.equal(await sheet.getByRole('button', { name: 'Save and turn on' }).isDisabled(), true);
  assert.match(await sheet.locator('.fl-why').innerText(), /Another rule here is already called “tick → everything”/);
  await sheet.getByRole('button', { name: 'Discard' }).click();
  await sheet.getByLabel('Describe a rule in your own words').fill('When someone uploads a DWG, tag the message');
  await sheet.getByRole('button', { name: 'Draft the rule' }).click();
  await sheet.locator('.fl-note.proposed').waitFor({ timeout: 90000 });
  assert.equal(await sheet.getByRole('button', { name: 'Approve and turn on' }).isDisabled(), true);
  assert.match(await sheet.locator('.fl-why').innerText(), /Tag the message: Tag: a tag starts with a letter/);
  console.log('FLOWMARKS E2E PASSED');
} catch (e) { await shot(page, 'flowmarks-FAIL'); throw e; } finally { await app.close(); owner.disconnect(); await hub.stop(); }
