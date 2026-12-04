// A newer revision in the same folder (Connect feature C2; docs/NEWER-REVISION.md). Ravi maps \\nas01\Project as Z:
// through the TEST-ONLY DEXCONNECT_TEST_DRIVES hook, whose "files" say what the Iso folder lists, so nothing here
// touches a real share or Explorer. Priya's hook lists nothing.
// Covers: a card for ISO-1001 Rev B.pdf shows "Rev C is in this folder" and opens Rev C (the Rev D drawing is another
// file type, so not offered); GA-101.pdf (no revision) shows nothing; Priya, whose folder lists no Rev C, sees nothing.
import assert from 'node:assert/strict';
import { startOffice, launch, both, shot, sleep } from './harness.mts';

const { owner, hub } = await startOffice('newerrev');
const UNC = '\\\\nas01\\Project';
const priyaHook = JSON.stringify({ drives: [{ letter: 'X:', root: UNC }] });
const raviHook = JSON.stringify({
  drives: [{ letter: 'Z:', root: UNC }],
  files: { [`${UNC}\\P12513\\Iso`]: ['GA-101.pdf', 'ISO-1001 Rev A.pdf', 'ISO-1001 Rev B.pdf', 'ISO-1001 Rev C.pdf', 'ISO-1001 Rev D.dwg'] },
});
const P = await launch('priya', 'Priya Raman', { width: 1440, height: 900, env: { DEXCONNECT_TEST_DRIVES: priyaHook } });
const R = await launch('ravi', 'Ravi Kumar', { width: 1440, height: 900, env: { DEXCONNECT_TEST_DRIVES: raviHook } });
const shell = (app: typeof P.app) => app.evaluate(() => (globalThis as unknown as { __dexTestShell: Array<{ kind: string; path: string }> }).__dexTestShell.slice());
try {
  const users = (await owner.request('directory.list')).users;
  const id = (name: string) => users.find((u: { account: string }) => u.account.endsWith(name))!.id;
  await owner.request('conv.create', { kind: 'space', name: 'P-12513 Piping', members: [id('priya'), id('ravi')] });
  for (const page of [P.page, R.page]) {
    await page.getByRole('button', { name: /^Spaces/ }).first().click();
    await page.locator('.sb-row', { hasText: 'P-12513 Piping' }).click();
    await page.locator('.dock textarea').waitFor();
  }
  await P.page.locator('.dock textarea').fill('GA is at X:\\P12513\\Iso\\GA-101.pdf');
  await P.page.locator('.dock textarea').press('Enter');
  await P.page.locator('.dock textarea').fill('Check X:\\P12513\\Iso\\ISO-1001 Rev B.pdf please');
  await P.page.locator('.dock textarea').press('Enter');

  const rRev = R.page.locator('.msg', { hasText: 'ISO-1001' }).last();
  await rRev.waitFor();
  await rRev.scrollIntoViewIfNeeded();
  const newer = rRev.locator('.lcard-newer');
  await newer.waitFor({ timeout: 15000 });
  assert.match(await newer.innerText(), /Rev C is in this folder · ISO-1001 Rev C\.pdf/, 'the highest of the same file type: not the Rev D drawing');
  const card = rRev.locator('.lcard.k-path');
  const openC = card.getByRole('button', { name: 'Open ISO-1001 Rev C.pdf' });
  assert.match(await openC.innerText(), /Open Rev C/);
  const cb = (await card.boundingBox())!;
  const names = await card.locator('.lcard-actions button').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  assert.ok(names.includes('Discuss'), 'Discuss is on the card');
  for (const b of await card.locator('.lcard-actions button').all()) {
    const bb = (await b.boundingBox())!;
    assert.ok(bb.x + bb.width <= cb.x + cb.width - 1 && bb.y + bb.height <= cb.y + cb.height, `${await b.getAttribute('aria-label')} is wholly inside the card`);
  }
  assert.equal(Math.round((await rRev.locator('.lcard-slot').boundingBox())!.height), 108, 'the card keeps its reserved box');
  for (const b of ['Open', 'Open folder', 'Copy path']) assert.equal(await card.getByRole('button', { name: b, exact: true }).count(), 1, `${b} stays`);
  const rGa = R.page.locator('.msg', { hasText: 'GA is at' }).last();
  await rGa.locator('.lcard.k-path').waitFor();
  await sleep(1500);
  assert.equal(await rGa.locator('.lcard-newer').count(), 0, 'GA-101.pdf has no revision');
  const pRev = P.page.locator('.msg', { hasText: 'ISO-1001' }).last();
  await pRev.locator('.lcard.k-path').waitFor();
  assert.equal(await pRev.locator('.lcard-newer').count(), 0, "Priya's folder lists no Rev C");

  await openC.click();
  await sleep(400);
  assert.deepEqual((await shell(R.app)).at(-1), { kind: 'file', path: `${UNC}\\P12513\\Iso\\ISO-1001 Rev C.pdf` }, 'opens Rev C through a form that works here');
  await both(R.page, 'newerrev-01-ravi');
  console.log('NEWERREV E2E PASSED');
} catch (e) {
  await shot(P.page, 'newerrev-FAIL-priya').catch(() => {});
  await shot(R.page, 'newerrev-FAIL-ravi').catch(() => {});
  throw e;
} finally {
  await P.app.close(); await R.app.close(); owner.disconnect(); await hub.stop();
}
