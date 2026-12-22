// The office language model as an administrator sees it (Control room ▸ Policies ▸ Rooms):
// the switches, the model, the engine, before the download and once the models are there.
// DEX_LLAMA_SERVER names llama-server.exe (the engine beside the hub); DEX_AI_GGUF and
// DEX_EMBED_GGUF the model files to put in place for the "ready" picture. Screenshots in out/aiadmin.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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
  const users = (await owner.request('directory.list')).users;
  // a packaged app signs in as the Windows account, not as Priya
  const priya = users.find((u: any) => u.account.endsWith('priya')) ?? users.find((u: any) => u.role === 'member')!;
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
  // another model is chosen, and it is not on the hub: not "Ready" on the word of the one before
  const gemma = LLM_MODELS[0], qwen = LLM_MODELS.find((m) => m.id === 'qwen3-4b-2507')!;
  const mark = path.join(dir, 'models', `${gemma.file}.ok`);
  fs.rmSync(mark, { force: true });
  for (const f of [qwen.file, `${qwen.file}.ok`]) fs.writeFileSync(path.join(dir, 'models', f), 'x');
  const db = new DatabaseSync(path.join(dir, 'hub.db'));
  const at = Date.now() - 86_400_000;
  db.prepare(`INSERT INTO meet_ai_minutes (occ_id, state, model, queued_at, started_at, done_at, lines) VALUES ('o-old', 'done', ?, ?, ?, ?, 26)`).run(qwen.id, at, at, at);
  db.close();
  await owner.request('admin.policy.set', { aiModel: qwen.id });
  await page.keyboard.press('Escape');
  await sleep(400);
  await openPanel();
  const steps = page.locator('.oai-steps');
  const step = (title: string) => steps.locator('.oai-step', { hasText: title });
  await step(qwen.name).and(page.locator('.done')).waitFor({ timeout: 10000 });
  assert.match(await step('In use').innerText(), /Last wrote the minutes of "A meeting" on .*\(26 lines\)/);
  await page.locator('.oai-card', { hasText: gemma.name }).click();
  await step(gemma.name).waitFor({ timeout: 10000 });
  await sleep(1000);
  assert.match(await step(gemma.name).innerText(), /Not downloaded yet/);
  assert.equal(await step('In use').count(), 0, 'the other model\'s minutes do not count as this one\'s');
  if (process.env.DEX_LLAMA_SERVER) assert.match(await page.locator('.oai .btn.primary').innerText(), /Download \(10\.\d GB\)/);
  // once it is on the hub: ready, and still not the one that wrote the last minutes
  for (const f of [gemma.file, gemma.helper!.file, `${gemma.helper!.file}.ok`]) if (!fs.existsSync(path.join(dir, 'models', f))) fs.writeFileSync(path.join(dir, 'models', f), 'x');
  fs.writeFileSync(mark, gemma.sha256);
  await page.keyboard.press('Escape');
  await sleep(400);
  await openPanel();
  await step(gemma.name).and(page.locator('.done')).waitFor({ timeout: 10000 });
  assert.match(await step('In use').innerText(), /No meeting has been written by it yet\. Qwen3 4B Instruct 2507 last wrote/);
  await both('03-office-ai-other-model');
  // the models on this PC instead: its app reports in, its own folder is shown, and nothing of the hub's counts
  const { hostname } = await import('node:os');
  await page.getByRole('button', { name: 'Run the models on this PC' }).click();
  await step('Runs on').filter({ hasText: 'Connected' }).waitFor({ timeout: 15000 });
  const said = await step('Runs on').innerText();
  assert.ok(!/Runs on the hub/.test(said), `${hostname()}: ${said}`);
  await step(gemma.name).filter({ hasText: 'Not downloaded yet' }).waitFor({ timeout: 10000 });
  // a packaged app brings its own engine
  if (process.env.DEX_LLAMA_SERVER || process.env.DEX_E2E_EXE) await step('The engine on').and(page.locator('.done')).waitFor({ timeout: 10000 });
  assert.notEqual(await page.locator('#oai-folder').inputValue(), path.join(dir, 'models'));
  // a folder that has the files: taken as they are, checked (these stand-ins fail the check and are not "ready")
  const other = path.join(dir, 'on-this-pc');
  await page.locator('#oai-folder').fill(other);
  await page.getByRole('button', { name: 'Move the models here' }).click();
  await page.waitForFunction((want: string) => (document.querySelector('#oai-folder') as HTMLInputElement | null)?.value === want && !document.querySelector('.oai-act .btn:not(.primary):nth-of-type(3)'), other, { timeout: 15000 });
  await both('04-office-ai-this-pc');
  await page.getByRole('button', { name: 'Run them on the hub again' }).click();
  await step('Runs on the hub').waitFor({ timeout: 10000 });
  await step(gemma.name).and(page.locator('.done')).waitFor({ timeout: 10000 });
  console.log('AIADMIN DONE');
} finally {
  await app.close().catch(() => {});
}
process.exit(0);
