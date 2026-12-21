// The office language model as an administrator sees it (Control room ▸ Policies ▸ Rooms):
// the switches, the model, the engine, before the download and once the models are there.
// DEX_LLAMA_SERVER names llama-server.exe (the engine beside the hub); DEX_AI_GGUF and
// DEX_EMBED_GGUF the model files to put in place for the "ready" picture. Screenshots in out/aiadmin.
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, sleep, OUT } from './harness.mts';
import { EMBED_MODELS, LLM_MODELS } from '../../../apps/hub/src/llm.ts';

const SHOTS = path.join(OUT, 'aiadmin');
fs.mkdirSync(SHOTS, { recursive: true });
const { owner, dir } = await startOffice('aiadmin');
const { app, page } = await launch('priya', 'Priya Raman', { width: 1440, height: 900 });
const both = async (name: string) => {
  for (const t of ['light', 'dark']) {
    await page.evaluate((x: string) => { document.documentElement.dataset.theme = x; }, t);
    await sleep(300);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${t}.png`) });
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
};
const openPanel = async () => {
  await page.locator('.me-btn').click();
  await page.getByRole('menuitem', { name: /Control room/ }).click();
  await page.getByRole('button', { name: /^Policies/ }).click();
  const row = page.locator('.setting', { hasText: 'Write minutes with the office language model' });
  await row.waitFor({ timeout: 15000 });
  await page.locator('.oai').evaluate((el: Element) => el.scrollIntoView({ block: 'center' }));
  await sleep(600);
};
try {
  const priya = (await owner.request('directory.list')).users.find((u: any) => u.account.endsWith('priya'))!;
  await owner.request('admin.setRole', { userId: priya.id, role: 'admin' });
  await owner.request('admin.policy.set', { vocabulary: ['FST/P12513', 'Jamnagar', 'Caesar II', 'Meera'] });
  await page.reload(); await page.locator('.frame').waitFor();
  await openPanel();
  await both('01-office-ai-not-downloaded');
  // the models in place, as after "Download"
  fs.mkdirSync(path.join(dir, 'models'), { recursive: true });
  for (const [m, file] of [[LLM_MODELS[0], process.env.DEX_AI_GGUF], [EMBED_MODELS[0], process.env.DEX_EMBED_GGUF]] as const) {
    if (!file) continue;
    // the panel reads the file and its checksum mark; a stand-in file is enough for the picture (the engine is not started)
    try { fs.linkSync(file, path.join(dir, 'models', m.file)); } catch { fs.writeFileSync(path.join(dir, 'models', m.file), ''); }
    fs.writeFileSync(path.join(dir, 'models', `${m.file}.ok`), m.sha256);
    // the model's draft head, when it has one
    if ('helper' in m && m.helper) { fs.writeFileSync(path.join(dir, 'models', m.helper.file), ''); fs.writeFileSync(path.join(dir, 'models', `${m.helper.file}.ok`), m.helper.sha256); }
  }
  await page.keyboard.press('Escape');
  await sleep(400);
  await openPanel();
  await both('02-office-ai-ready');
  console.log('AIADMIN SHOTS DONE');
} finally {
  await app.close().catch(() => {});
}
process.exit(0);
