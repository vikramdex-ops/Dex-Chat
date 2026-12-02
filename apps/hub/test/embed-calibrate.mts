// Calibrate the meaning threshold for Office memory (not part of npm test: needs llama-server and
// the embedding model). DEX_LLAMA_SERVER and DEX_EMBED_GGUF as in ai-live.mts. Prints the cosine of
// each question against lines that do and do not answer it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EMBED_MODELS, Llm } from '../src/llm.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'embcal-'));
fs.mkdirSync(path.join(dir, 'models'));
const m = EMBED_MODELS[0];
fs.linkSync(process.env.DEX_EMBED_GGUF!, path.join(dir, 'models', m.file));
fs.writeFileSync(path.join(dir, 'models', `${m.file}.ok`), m.sha256);
const e = new Llm({ dataDir: dir, model: () => m.id, kind: 'embed', log: () => {} });
const lines = [
  'I think we should go from 8 inch to 10 inch schedule 40 on the header.',
  'The hydraulic check showed the header is undersized for the new pumps.',
  'We agreed to submit FST isometrics through the client portal with a transmittal.',
  'Send the isos to the client through the portal with a transmittal number.',
  'Who will talk to the client about the tie-in shutdown window?',
  'The north rack is reserved for future expansion.',
  'Good morning everyone, can you all hear me?',
  'My kid has a school function so I will leave early today.',
];
const questions = ['pipe sizes for the pumps', 'drawing transmittal process', 'plant shutdown planning', 'pipe rack space'];
const lv = await e.embed(lines.map((l) => `search_document: ${l}`));
for (const q of questions) {
  const [qv] = await e.embed([`search_query: ${q}`]);
  const sims = lv.map((v, i) => ({ s: v.reduce((a, x, k) => a + x * qv[k], 0), l: lines[i] })).sort((a, b) => b.s - a.s);
  console.log(`\n${q}`);
  for (const x of sims) console.log(`  ${x.s.toFixed(3)}  ${x.l}`);
}
e.stop();
process.exit(0);
