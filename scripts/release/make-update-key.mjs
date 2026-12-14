// Makes the key that signs the update feed, once, on the release PC (docs/RELEASING.md).
//
//   node scripts/release/make-update-key.mjs [--out <file>]
//
// The private key goes to the file only, readable by this Windows user only. It is never printed,
// and a key that is already there is never replaced: installed apps trust that one. What is printed
// is the public key, for UPDATE_KEYS in packages/core/src/feed.ts.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { newUpdateKey, publicKeyOf } from '../../packages/core/src/feed-sign.ts';

const { values: a } = parseArgs({ options: { out: { type: 'string' } } });
const file = path.resolve(a.out ?? path.join(os.homedir(), '.dexterity-connect-build', 'update-signing.key'));
const stop = (text) => { console.error(`STOPPED: ${text}`); process.exit(1); };

// inside a checkout it would sooner or later be committed, and the repository is public
for (let d = path.dirname(file); ; d = path.dirname(d)) {
  if (fs.existsSync(path.join(d, '.git'))) stop(`${file} is inside a Git repository. Keep the key outside it.`);
  if (d === path.dirname(d)) break;
}

/** Only this user may open it: inherited rights off, one right given. */
function onlyMe(p) {
  if (process.platform !== 'win32') { fs.chmodSync(p, 0o600); return; }
  const me = `${process.env.USERDOMAIN ?? os.hostname()}\\${os.userInfo().username}`;
  execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'), [p, '/inheritance:r', '/grant:r', `${me}:F`], { stdio: 'pipe', windowsHide: true });
}

fs.mkdirSync(path.dirname(file), { recursive: true });
let fd;
try { fd = fs.openSync(file, 'wx', 0o600); } catch (err) {
  if (err.code !== 'EEXIST') throw err;
  let pub = '';
  try { pub = ` Its public key: ${publicKeyOf(fs.readFileSync(file, 'utf8'))}`; } catch { /* not readable, or not a key */ }
  stop(`${file} already exists, and is left as it is.${pub}`);
}
try {
  // locked while still empty, so the key is never readable by anyone else
  onlyMe(file);
  const key = newUpdateKey();
  fs.writeSync(fd, key.privateKey);
  fs.closeSync(fd);
  console.log(`Update signing key made: ${file}`);
  console.log(`Public key: ${key.publicKey}`);
  console.log('Copy the file to a safe place that is not on this PC (docs/RELEASING.md): without it, installed apps cannot be updated.');
} catch (err) {
  try { fs.closeSync(fd); } catch { /* closed */ }
  fs.rmSync(file, { force: true });
  stop(`the key could not be kept to this user, so it was not made: ${err.message}`);
}
