// Makes the key that signs the update feed, once, on the release PC (docs/RELEASING.md), or puts a
// passphrase on the one that is there.
//
//   node scripts/release/make-update-key.mjs [--out <file>]            make it
//   node scripts/release/make-update-key.mjs --protect [--out <file>]  put a passphrase on it
//   node scripts/release/make-update-key.mjs --check [--out <file>]    is the passphrase right?
//
// The private key goes to the file only, locked with a passphrase that is typed here and at each release,
// and readable by this Windows user only. Neither is ever printed, and a key that is already there is
// never replaced by another: installed apps trust that one. What is printed is the public key, for
// UPDATE_KEYS in packages/core/src/feed.ts. --passphrase-stdin takes the passphrase from standard input.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { keyIsLocked, lockKey, newUpdateKey, publicKeyOf } from '../../packages/core/src/feed-sign.ts';
import { readPassphrase } from './passphrase.mjs';

const MIN_LENGTH = 14;
const { values: a } = parseArgs({ options: { out: { type: 'string' }, protect: { type: 'boolean', default: false }, check: { type: 'boolean', default: false }, 'passphrase-stdin': { type: 'boolean', default: false } } });
const file = path.resolve(a.out ?? path.join(os.homedir(), '.dexterity-connect-build', 'update-signing.key'));
const stop = (text) => { console.error(`STOPPED: ${text}`); process.exit(1); };
const orStop = async (f) => { try { return await f(); } catch (err) { return stop(err.message); } };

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

/** A file that was not there, locked to this user while still empty, so the key is never readable by anyone else. */
function writeNew(p, text) {
  const fd = fs.openSync(p, 'wx', 0o600);
  try {
    onlyMe(p);
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
  } catch (err) {
    try { fs.closeSync(fd); } catch { /* closed */ }
    fs.rmSync(p, { force: true });
    throw new Error(`the key could not be kept to this user, so it was not written: ${err.message}`);
  }
}

/** A new passphrase, typed twice (once on standard input). */
async function newPassphrase() {
  const typed = await readPassphrase(`New passphrase for the update signing key (at least ${MIN_LENGTH} characters, for example four or five words): `, a['passphrase-stdin']);
  if ([...typed].length < MIN_LENGTH) throw new Error(`the passphrase needs at least ${MIN_LENGTH} characters. Nothing was changed.`);
  if (!a['passphrase-stdin'] && (await readPassphrase('The same again: ')) !== typed) throw new Error('the two were not the same. Nothing was changed.');
  return typed;
}

if (a.protect || a.check) {
  if (!fs.existsSync(file)) stop(`there is no update signing key at ${file}`);
  const pem = fs.readFileSync(file, 'utf8');
  if (a.check) {
    const pass = keyIsLocked(pem) ? await orStop(() => readPassphrase('Passphrase of the update signing key: ', a['passphrase-stdin'])) : undefined;
    console.log(`The key opens. Public key: ${await orStop(() => publicKeyOf(pem, pass))}`);
    process.exit(0);
  }
  if (keyIsLocked(pem)) stop(`${file} already has a passphrase, and is left as it is.`);
  const pub = await orStop(() => publicKeyOf(pem));
  const pass = await orStop(newPassphrase);
  const next = `${file}.new`;
  fs.rmSync(next, { force: true }); // from a run that was cut off: the key itself is still in `file`
  await orStop(() => writeNew(next, lockKey(pem, pass)));
  // only a locked key that opens, and is the same key, takes the place of the open one
  try {
    if (publicKeyOf(fs.readFileSync(next, 'utf8'), pass) !== pub) throw new Error('it is not the same key');
    fs.renameSync(next, file);
  } catch (err) {
    fs.rmSync(next, { force: true });
    stop(`the locked key could not be put in place, so nothing was changed: ${err.message}`);
  }
  console.log(`The update signing key now needs its passphrase: ${file}`);
  console.log(`Public key, as before: ${pub}`);
  console.log('Make a new backup copy of the file, destroy any copy made before now (it opens without the passphrase), and keep the passphrase apart from both.');
  process.exit(0);
}

if (fs.existsSync(file)) {
  const pem = fs.readFileSync(file, 'utf8');
  let pub = '';
  try { if (!keyIsLocked(pem)) pub = ` Its public key: ${publicKeyOf(pem)}`; } catch { /* not a key */ }
  stop(`${file} already exists, and is left as it is.${pub}`);
}
const pass = await orStop(newPassphrase);
fs.mkdirSync(path.dirname(file), { recursive: true });
const key = newUpdateKey();
await orStop(() => writeNew(file, lockKey(key.privateKey, pass)));
console.log(`Update signing key made: ${file}`);
console.log(`Public key: ${key.publicKey}`);
console.log('Copy the file to a safe place that is not on this PC, and keep the passphrase apart from it (docs/RELEASING.md): without both, installed apps cannot be updated.');
