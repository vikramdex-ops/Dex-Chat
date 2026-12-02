// The speech model that ships with the app (Moonshine Base, 8-bit), fetched once from Hugging Face
// into build/speech-models and checked against the sizes and SHA-256 sums below. The installer
// carries it as resources/speech-models, so meetings are written down from the first day, offline.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = 'onnx-community/moonshine-base-ONNX';
const REV = 'main';
const dir = path.resolve(here, '..', 'build', 'speech-models', ...REPO.split('/'));
const FILES = JSON.parse(fs.readFileSync(path.join(here, 'speech-model.lock.json'), 'utf-8'));

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
let fetched = 0;
for (const [file, want] of Object.entries(FILES)) {
  const dest = path.join(dir, file);
  if (fs.existsSync(dest) && fs.statSync(dest).size === want.size && sha(dest) === want.sha256) continue;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = await fetch(`https://huggingface.co/${REPO}/resolve/${REV}/${file}`);
  if (!res.ok) throw new Error(`speech model: ${file} could not be fetched (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (buf.length !== want.size || got !== want.sha256) throw new Error(`speech model: ${file} does not match its recorded size and checksum`);
  fs.writeFileSync(dest, buf);
  fetched++;
}
if (fetched) console.log(`speech model: fetched ${fetched} file(s) into ${path.relative(process.cwd(), dir)}`);
