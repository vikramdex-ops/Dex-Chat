// Whether the macOS installers downloaded from a release are the ones the mac workflow built.
//
//   node scripts/release/check-mac.mjs --record mac-sha256.json --dir <folder> --version 0.1.12 --commit <full sha>
//
// The release page is not proof: whoever can write to it can swap a file, and SHA256SUMS.txt with it.
// The record is the artifact mac-sha256 of the workflow's own run in the source repository
// (.github/workflows/mac.yml), which only that run could write. Build-Release.ps1 -AddMac finds the
// run and calls this before it signs anything; whatever does not match stops it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values: a } = parseArgs({ options: { record: { type: 'string' }, dir: { type: 'string' }, version: { type: 'string' }, commit: { type: 'string' } } });
const stop = (why) => { console.error(`The macOS installers were not accepted: ${why}`); process.exit(1); };
for (const k of ['record', 'dir', 'version', 'commit']) if (!a[k]) stop(`--${k} is required`);
if (!/^[0-9a-f]{40}$/.test(a.commit)) stop(`${a.commit} is not a full commit`);

let rec = null;
try { rec = JSON.parse(fs.readFileSync(a.record, 'utf8')); } catch { /* said below */ }
if (!rec || typeof rec !== 'object') stop(`${a.record} is not a record of the mac workflow`);
if (rec.version !== a.version) stop(`the record is for ${rec.version}, not ${a.version}`);
if (rec.commit !== a.commit) stop(`they were built from ${rec.commit}, and the release from ${a.commit}`);
for (const cpu of ['arm64', 'x64']) {
  const name = `DexterityConnect-${a.version}-mac-${cpu}.dmg`;
  const want = rec.files?.[name];
  if (typeof want !== 'string' || !/^[0-9a-f]{64}$/.test(want)) stop(`nothing recorded for ${name}`);
  const file = path.join(a.dir, name);
  if (!fs.existsSync(file)) stop(`${name} is missing`);
  const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (got !== want) stop(`${name} is not the file the mac workflow built (SHA-256 ${got}, recorded ${want})`);
  console.log(`${name}: as built by the mac workflow (${got})`);
}
