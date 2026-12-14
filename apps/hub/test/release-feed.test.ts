// The release scripts' side of signed updates: no key, no feed; what is written is what the apps
// accept; the macOS installers are added later and signed again; the key is never printed or replaced.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newUpdateKey, parseFeed } from '@dex/core/updates';

const dirs: string[] = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dexrelfeed-')); dirs.push(d); return d; };
const script = (name: string) => path.resolve(import.meta.dirname, '../../../scripts/release', name);
const run = (name: string, args: string[]) => { const r = spawnSync(process.execPath, [script(name), ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr }; };

const key = newUpdateKey();
const V = '0.1.300';
function release() {
  const dir = tmp();
  const keyFile = path.join(tmp(), 'k.key');
  fs.writeFileSync(keyFile, key.privateKey);
  fs.writeFileSync(path.join(dir, `DexterityConnect-Setup-${V}.exe`), 'app');
  fs.writeFileSync(path.join(dir, `DexterityConnectHub-Setup-${V}.exe`), 'hub');
  const out = path.join(tmp(), 'stable.json');
  const base = ['--dir', dir, '--channel', 'stable', '--version', V, '--base-url', 'https://example.com/v', '--out', out];
  return { dir, keyFile, out, base };
}
const read = (f: string) => parseFeed(JSON.parse(fs.readFileSync(f, 'utf8')), { trustedKeys: [key.publicKey] });

test('a feed is written only with a key the apps trust', () => {
  const { dir, keyFile, out, base } = release();
  assert.match(run('make-feed.mjs', base).out, /--key-file is required/);
  assert.match(run('make-feed.mjs', [...base, '--key-file', path.join(dir, 'none.key')]).out, /no update signing key/);
  // a key the apps do not have built in: refused, as the installed apps would
  const wrong = run('make-feed.mjs', [...base, '--key-file', keyFile]);
  assert.notEqual(wrong.code, 0);
  assert.match(wrong.out, /installed apps would refuse this feed/);
  assert.ok(!fs.existsSync(out), 'nothing was written');
  const ok = run('make-feed.mjs', [...base, '--key-file', keyFile, '--trust', key.publicKey]);
  assert.equal(ok.code, 0, ok.out);
  assert.equal(read(out)?.version, V);
  assert.ok(!ok.out.includes(key.privateKey.split('\n')[1]) && !wrong.out.includes(key.privateKey.split('\n')[1]), 'the key is not printed');
  // the check before publishing uses the built-in keys, so this feed stops there
  const v = run('verify-feed.mjs', ['--feed', out, '--channel', 'stable', '--version', V]);
  assert.equal(v.code, 1);
  assert.match(v.out, /installed apps would refuse/);
});

test('the macOS installers are added to the published feed, which is signed again', () => {
  const { keyFile, out, base } = release();
  const sign = ['--key-file', keyFile, '--trust', key.publicKey];
  assert.equal(run('make-feed.mjs', [...base, ...sign]).code, 0);
  const before = read(out)!;
  const dmgs = (version: string) => { const d = tmp(); for (const a of ['arm64', 'x64']) fs.writeFileSync(path.join(d, `DexterityConnect-${version}-mac-${a}.dmg`), a); return d; };
  const mac = dmgs(V);
  const add = (from: string, version = V) => run('make-feed.mjs', ['--add-to', from, '--dir', version === V ? mac : dmgs(version), '--channel', 'stable', '--version', version, '--base-url', 'https://example.com/v', '--out', out, ...sign]);
  const r = add(out);
  assert.equal(r.code, 0, r.out);
  const now = read(out)!;
  assert.deepEqual(now.assets.map((a) => a.platform), ['win-x64', 'hub-win-x64', 'mac-arm64', 'mac-x64']);
  assert.notEqual(now.signature, before.signature);
  assert.equal(now.releasedAt, before.releasedAt);
  // again: the same ones, not doubled
  assert.equal(add(out).code, 0);
  assert.deepEqual(read(out), now);
  // others in the place of ones already signed: only when asked for
  const arm = path.join(mac, `DexterityConnect-${V}-mac-arm64.dmg`);
  fs.writeFileSync(arm, 'another');
  const other = add(out);
  assert.notEqual(other.code, 0);
  assert.match(other.out, /already has another mac-arm64/);
  assert.deepEqual(read(out), now, 'the feed is as it was');
  assert.equal(run('make-feed.mjs', ['--add-to', out, '--replace', '--dir', mac, '--channel', 'stable', '--version', V, '--base-url', 'https://example.com/v', '--out', out, ...sign]).code, 0);
  assert.equal(read(out)!.assets.length, 4);
  assert.equal(read(out)!.assets.find((a) => a.platform === 'mac-arm64')!.size, 7);
  // a newer release in the feed is left alone, and a feed someone changed is not vouched for
  assert.match(add(out, '0.1.299').out, /left alone/);
  const bad = path.join(tmp(), 'bad.json');
  fs.writeFileSync(bad, JSON.stringify({ ...now, assets: now.assets.map((a) => ({ ...a, size: a.size + 1 })) }));
  assert.match(add(bad).out, /not a feed signed with a trusted key/);
});

test('only this release\'s own installers are signed: an older one in the folder stops it', () => {
  for (const stale of ['DexterityConnect-Setup-0.1.299.exe', 'DexterityConnect-0.1.299-mac-arm64.dmg', 'DexterityConnect-0.1.299.apk', 'DexterityConnectHub-Setup-0.1.299.exe', `DexterityConnect-Setup-${V}-copy.exe`, `DexterityConnect-Setup-${V} (1).exe`, `DexterityConnect-${V}-mac-universal.dmg`, 'DexterityConnectHub-0.1.299-win-x64.zip']) {
    const { dir, keyFile, out, base } = release();
    fs.writeFileSync(path.join(dir, stale), 'old');
    const r = run('make-feed.mjs', [...base, '--key-file', keyFile, '--trust', key.publicKey]);
    assert.notEqual(r.code, 0, stale);
    assert.match(r.out, /not this release's version/, stale);
    assert.ok(!fs.existsSync(out), stale);
  }
  // the whole set, with the copies that have no version in their names
  const { dir, keyFile, out, base } = release();
  for (const n of [`DexterityConnect-${V}.apk`, `DexterityConnectHub-${V}-win-x64.zip`, 'DexterityConnect-Setup.exe', 'DexterityConnectHub-Setup.exe', 'DexterityConnect-mac-arm64.dmg', 'DexterityConnect-mac-x64.dmg', 'DexterityConnect.apk', 'DexterityConnectHub-win-x64.zip', 'notes.md']) fs.writeFileSync(path.join(dir, n), n);
  const ok = run('make-feed.mjs', [...base, '--key-file', keyFile, '--trust', key.publicKey]);
  assert.equal(ok.code, 0, ok.out);
  assert.deepEqual(read(out)!.assets.map((a) => [a.platform, a.file]).sort(), [['android', `DexterityConnect-${V}.apk`], ['hub-win-x64', `DexterityConnectHub-Setup-${V}.exe`], ['win-x64', `DexterityConnect-Setup-${V}.exe`]]);
});

test('the macOS installers are only the ones the mac workflow recorded for this version and commit', () => {
  const commit = 'a'.repeat(40);
  const dir = tmp();
  const names = ['arm64', 'x64'].map((c) => `DexterityConnect-${V}-mac-${c}.dmg`);
  for (const n of names) fs.writeFileSync(path.join(dir, n), n);
  const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
  const good = { version: V, commit, files: Object.fromEntries(names.map((n) => [n, sha(n)])) };
  const check = (rec: unknown, want = commit) => {
    const f = path.join(tmp(), 'mac-sha256.json');
    fs.writeFileSync(f, typeof rec === 'string' ? rec : JSON.stringify(rec));
    return run('check-mac.mjs', ['--record', f, '--dir', dir, '--version', V, '--commit', want]);
  };
  const ok = check(good);
  assert.equal(ok.code, 0, ok.out);
  for (const [rec, why] of [
    [{ ...good, version: '0.1.299' }, /record is for 0\.1\.299/],
    [{ ...good, commit: 'b'.repeat(40) }, /built from b{40}/],
    [{ ...good, files: { [names[0]]: sha(names[0]) } }, /nothing recorded for .*x64/],
    [{ ...good, files: { ...good.files, [names[1]]: sha('x') } }, /x64\.dmg is not the file/],
    [{ version: V, commit }, /nothing recorded/], ['{', /not a record/], ['null', /not a record/],
  ] as Array<[unknown, RegExp]>) {
    const r = check(rec);
    assert.equal(r.code, 1, JSON.stringify(rec));
    assert.match(r.out, why);
  }
  assert.equal(check(good, 'aaaaaaa').code, 1, 'the whole commit, not a short one');
  fs.writeFileSync(path.join(dir, names[0]), 'swapped on the release page');
  assert.match(check(good).out, /arm64\.dmg is not the file/);
  fs.rmSync(path.join(dir, names[0]));
  assert.match(check(good).out, /arm64\.dmg is missing/);
});

test('GitHub makes the checksums without a key, and no feed', () => {
  const { dir, out } = release();
  const r = run('make-feed.mjs', ['--dir', dir, '--sums-only']);
  assert.equal(r.code, 0, r.out);
  assert.match(fs.readFileSync(path.join(dir, 'SHA256SUMS.txt'), 'utf8'), /DexterityConnectHub-Setup-0\.1\.300\.exe/);
  assert.ok(!fs.existsSync(out));
});

test('the key script writes a key once, for this user only, and prints only the public half', () => {
  const file = path.join(tmp(), 'sub', 'update.key');
  const first = run('make-update-key.mjs', ['--out', file]);
  assert.equal(first.code, 0, first.out);
  const pem = fs.readFileSync(file, 'utf8');
  assert.match(pem, /^-----BEGIN PRIVATE KEY-----/);
  assert.ok(!first.out.includes(pem.split('\n')[1]), 'the private key is not printed');
  assert.match(first.out, /Public key: [A-Za-z0-9+/]{43}=/);
  if (process.platform === 'win32') {
    const acl = spawnSync('icacls', [file], { encoding: 'utf8' }).stdout;
    const entries = acl.split(/\r?\n/).filter((l) => /:\(/.test(l));
    assert.equal(entries.length, 1, acl);
    assert.ok(entries[0].toLowerCase().includes(os.userInfo().username.toLowerCase()));
  }
  const again = run('make-update-key.mjs', ['--out', file]);
  assert.equal(again.code, 1);
  assert.match(again.out, /already exists/);
  assert.equal(fs.readFileSync(file, 'utf8'), pem, 'the key there is kept');
  // never inside a checkout: the repository is public
  const inside = path.resolve(import.meta.dirname, 'never.key');
  assert.match(run('make-update-key.mjs', ['--out', inside]).out, /inside a Git repository/);
  assert.ok(!fs.existsSync(inside));
});
