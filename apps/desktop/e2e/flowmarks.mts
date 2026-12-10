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
  assert.match((await good.locator('.auto-run').getAttribute('title'))!, /title “GENERAL ARRANGEMENT”, revision C, number DDS-JR-GA-101/);
  // a scan: tagged, and marked as having found nothing
  const scan = await post('P12513-scan.pdf', buildPdf({ pages: [{ content: 'q 500 0 0 700 0 0 cm /Im0 Do Q' }] }));
  assert.equal(await scan.locator('.auto-tag').innerText(), '#review');
  assert.equal((await scan.locator('.auto-run.partial').textContent())!.trim(), 'No text layer, title block not read · Tagged #review');
  assert.match((await scan.locator('.auto-run').getAttribute('title'))!, /it has no text layer/);
  // a real CAD export from this PC, when there is one (DEX_E2E_PDF): whatever it finds, never a file name
  const real = process.env.DEX_E2E_PDF;
  if (real && fs.existsSync(real)) {
    const m = await post(path.basename(real), fs.readFileSync(real));
    const title = (await m.locator('.auto-run').getAttribute('title'))!;
    console.log(`${path.basename(real)}: ${(await m.locator('.auto-run').textContent())!.trim()} | ${title.split('\n')[0]}`);
    assert.doesNotMatch(title, /title “[^”]*\.(sha|dwg|dgn|i\d\d)”/i);
  }
  await shot(page, 'flowmarks-01-messages');

  // the owner was told about the scan by the system bot
  const dms = await page.evaluate(async (sys) => {
    const convs = await (window as any).dex.request('conv.list');
    const dm = convs.find((c: any) => c.kind === 'direct' && c.members.includes(sys));
    const l = dm ? await (window as any).dex.request('msg.list', { convId: dm.id }) : [];
    return (Array.isArray(l) ? l : l.messages).map((m: any) => m.body);
  }, hub.system.id);
  assert.ok(dms.some((b: string) => b.includes('ran, but found nothing to read') && b.includes('P12513-scan.pdf')), dms.join('\n---\n'));

  // the mark opens that rule's run log
  await scan.locator('.auto-run').click();
  const sheet = page.getByRole('dialog', { name: 'Automations' });
  await sheet.locator('.fl-log-table .chip', { hasText: 'Ran, nothing found' }).first().waitFor({ timeout: 10000 });
  assert.match(await sheet.locator('.fl-log-table').innerText(), /○ nothing found: Could not read P12513-scan\.pdf/);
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
  console.log('FLOWMARKS E2E PASSED');
} catch (e) { await shot(page, 'flowmarks-FAIL'); throw e; } finally { await app.close(); owner.disconnect(); await hub.stop(); }
