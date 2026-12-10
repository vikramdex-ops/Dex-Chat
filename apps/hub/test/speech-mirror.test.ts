import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { downloadVerified } from '@dex/core/updates';
import { SpeechMirror } from '../src/speech-mirror.ts';

const dirs: string[] = [];
const closers: Array<() => unknown> = [];
after(async () => { for (const c of closers.reverse()) await c(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dexspeech-')); dirs.push(d); return d; };

async function serve() {
  const dir = tmp();
  const mirror = new SpeechMirror({ dir });
  const s = http.createServer((req, res) => { if (!mirror.handle(req, res)) { res.writeHead(418); res.end(); } });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  closers.push(() => s.close());
  return { dir, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
}

test('a model the hub holds is listed with sizes and checksums, and a PC downloads it verified', async () => {
  const { dir, base } = await serve();
  const folder = path.join(dir, 'indic-flex');
  fs.mkdirSync(folder, { recursive: true });
  const enc = crypto.randomBytes(70_000);
  fs.writeFileSync(path.join(folder, 'encoder.onnx'), enc);
  fs.writeFileSync(path.join(folder, 'vocab.json'), '["a","b"]');
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'not for the PCs');

  const list = await (await fetch(`${base}/speech-models/indic-flex/manifest.json`)).json() as { files: { file: string; size: number; sha512: string }[] };
  assert.deepEqual(list.files.map((f) => f.file), ['encoder.onnx', 'vocab.json']);
  const e = list.files[0];
  assert.equal(e.size, enc.length);
  assert.equal(e.sha512, crypto.createHash('sha512').update(enc).digest('base64'));

  const dest = path.join(tmp(), 'encoder.onnx');
  await downloadVerified(`${base}/speech-models/indic-flex/encoder.onnx`, dest, e, { allowHttp: true });
  assert.ok(fs.readFileSync(dest).equals(enc));

  const part = await fetch(`${base}/speech-models/indic-flex/encoder.onnx`, { headers: { range: 'bytes=10-19' } });
  assert.equal(part.status, 206);
  assert.ok(Buffer.from(await part.arrayBuffer()).equals(enc.subarray(10, 20)));
});

test('the list follows the files: a replaced file gets a new checksum', async () => {
  const { dir, base } = await serve();
  const folder = path.join(dir, 'indic-flex');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'vocab.json'), '["a"]');
  const first = await (await fetch(`${base}/speech-models/indic-flex/manifest.json`)).json() as { files: { sha512: string }[] };
  fs.writeFileSync(path.join(folder, 'vocab.json'), '["a","b","c"]');
  const second = await (await fetch(`${base}/speech-models/indic-flex/manifest.json`)).json() as { files: { sha512: string }[] };
  assert.notEqual(first.files[0].sha512, second.files[0].sha512);
});

test('a model that is not on the hub, other files and other paths are refused', async () => {
  const { dir, base } = await serve();
  fs.mkdirSync(path.join(dir, 'indic-flex'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'indic-flex', 'notes.txt'), 'x');
  fs.writeFileSync(path.join(dir, 'secret.onnx'), 'x');
  assert.equal((await fetch(`${base}/speech-models/absent/manifest.json`)).status, 404);
  assert.equal((await fetch(`${base}/speech-models/indic-flex/manifest.json`)).status, 404, 'a folder with nothing to serve');
  assert.equal((await fetch(`${base}/speech-models/indic-flex/notes.txt`)).status, 404);
  assert.equal((await fetch(`${base}/speech-models/indic-flex/..%2Fsecret.onnx`)).status, 404);
  assert.equal((await fetch(`${base}/speech-models/indic-flex/encoder.onnx`, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${base}/other`)).status, 418, 'not this module\'s path');
});
