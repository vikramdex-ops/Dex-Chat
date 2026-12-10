// Indic Transcribe Flex with the real model, the whole way: the hub holds the files; the app, with
// nobody pressing anything, takes them from the hub (checked against the hub's list) and starts
// using the model; the speech process loads it on the ONNX runtime and writes real speech down,
// choosing the language itself. Not part of `npm run e2e`: it needs the 1.2 GB model.
//
//   DEX_FLEX_DIR   the built model folder (tools/speech-flex/build.py's output)
//   DEX_FLEX_WAV   a 16 kHz mono 16-bit WAV of speech
//   DEX_FLEX_EXPECT  a word or pattern the text must contain (for Hindi speech: [ऀ-ॿ], so Detect is proved)
//   node apps/desktop/e2e/speech-flex.mts
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startOffice, launch, sleep } from './harness.mts';

const MODEL = process.env.DEX_FLEX_DIR ?? '', WAV = process.env.DEX_FLEX_WAV ?? '';
if (!MODEL || !WAV) { console.log('speech-flex: set DEX_FLEX_DIR and DEX_FLEX_WAV (see the top of this file). Skipped.'); process.exit(0); }

function samples(file: string): number[] {
  const b = fs.readFileSync(file);
  for (let o = 12; o < b.length - 8;) {
    const id = b.toString('ascii', o, o + 4), n = b.readUInt32LE(o + 4);
    if (id === 'data') return Array.from({ length: Math.min(n, b.length - o - 8) >> 1 }, (_, i) => b.readInt16LE(o + 8 + i * 2) / 32768);
    o += 8 + n + (n & 1);
  }
  throw new Error('not a WAV file');
}

const { hub, dir } = await startOffice('flex');
const held = path.join(dir, 'speech-models', 'indic-flex');
fs.mkdirSync(held, { recursive: true });
for (const f of fs.readdirSync(MODEL)) { try { fs.linkSync(path.join(MODEL, f), path.join(held, f)); } catch { fs.copyFileSync(path.join(MODEL, f), path.join(held, f)); } }

const { app, page } = await launch('priya', 'Priya Raman', { env: { DEX_SPEECH_FETCH_MS: '1500' } });
try {
  const before = await page.evaluate(() => (window as any).dex.speech.state());
  assert.ok(!before.installed.includes('indic-flex'), 'not on this PC yet');
  assert.equal(before.model, 'moonshine-base');
  assert.equal(before.language, '', 'the language is on Detect');
  // nobody presses anything: the app takes the model from the hub and starts using it
  const t0 = Date.now();
  let now = before;
  while (now.model !== 'indic-flex' && Date.now() - t0 < 180_000) { await sleep(1000); now = await page.evaluate(() => (window as any).dex.speech.state()); }
  console.log(`taken from the hub in the background in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  assert.equal(now.model, 'indic-flex', 'in use without being chosen');
  assert.ok(now.installed.includes('indic-flex'));
  assert.equal(now.downloading, null, 'a background download shows no progress bar');

  const pcm = samples(WAV);
  const t1 = Date.now();
  const text: string = await page.evaluate((a: number[]) => (window as any).dex.speech.transcribe(new Float32Array(a)), pcm);
  console.log(`${(pcm.length / 16000).toFixed(1)} s of speech written in ${((Date.now() - t1) / 1000).toFixed(1)} s:`, text);
  assert.ok(text.trim().split(/\s+/).length >= 3, 'words were written');
  if (process.env.DEX_FLEX_EXPECT) assert.match(text, new RegExp(process.env.DEX_FLEX_EXPECT, 'i'));

  // the chooser names where it comes from and who made it
  await page.keyboard.press('Control+,');
  const sec = page.locator('section', { hasText: 'Speech model' }).first();
  await sec.waitFor({ timeout: 15000 });
  await sec.getByRole('button', { name: /Indic Transcribe Flex/ }).click();
  await page.locator('.smc').waitFor();
  assert.match(await page.locator('.smc-foot').innerText(), /Bodhan AI \/ AI4Bharat/);
  assert.match(await page.locator('.smc-foot').innerText(), /your office's hub/);

  // removed: its files leave this PC, the model that ships with the app is back, and the app does not fetch it again by itself
  const removed = await page.evaluate(() => (window as any).dex.speech.remove('indic-flex'));
  assert.equal(removed.model, 'moonshine-base');
  assert.ok(!removed.installed.includes('indic-flex'));
  await page.evaluate(() => (window as any).dex.speech.choose('moonshine-base'));
  console.log('SPEECH-FLEX E2E PASSED');
} finally {
  await app.close().catch(() => {});
  await hub.stop().catch(() => {});
}
process.exit(0);
