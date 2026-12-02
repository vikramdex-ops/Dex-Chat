// Preferences ▸ Speech and the model chooser, as people see them: light and dark, the more-models
// list, and a narrow window. Screenshots in out/speechui.
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, sleep, OUT } from './harness.mts';

const SHOTS = path.join(OUT, 'speechui');
fs.mkdirSync(SHOTS, { recursive: true });
await startOffice('speechui');
const { app, page } = await launch('priya', 'Priya Raman', { width: 1440, height: 900 });
const both = async (name: string) => {
  for (const t of ['light', 'dark']) {
    await page.evaluate((x: string) => { document.documentElement.dataset.theme = x; }, t);
    await sleep(450);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${t}.png`) });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
};
try {
  await page.keyboard.press('Control+,');
  const sec = page.locator('section', { hasText: 'Speech model' }).first();
  await sec.waitFor({ timeout: 15000 });
  await sec.scrollIntoViewIfNeeded();
  await sleep(500);
  await both('01-preferences-speech');
  await sec.getByRole('button', { name: /Moonshine Base/ }).click();
  await page.locator('.smc').waitFor();
  await sleep(700);
  await both('02-chooser');
  await page.locator('.smc-more').click();
  await page.locator('.smc-list').waitFor();
  await sleep(500);
  await both('03-more-models');
  await page.locator('.smc-head').getByRole('button', { name: 'Back to the main models' }).click();
  await page.setViewportSize({ width: 640, height: 860 });
  await sleep(600);
  await page.screenshot({ path: path.join(SHOTS, '04-chooser-narrow.png') });
  console.log('SPEECHUI SHOTS DONE');
} finally {
  await app.close().catch(() => {});
}
process.exit(0);
