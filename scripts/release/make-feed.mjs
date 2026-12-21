// Builds the signed update feed (<channel>.json) and SHA256SUMS.txt for a release from the files in
// a folder. Used by Build-Release.ps1 right before publishing to the public release repository.
//
//   node scripts/release/make-feed.mjs --dir release-files --channel beta --version 0.1.12 \
//        --base-url https://github.com/dexterity-admin/dexterity-connect/releases/download/v0.1.12 \
//        --notes-file notes.md --key-file <private key> --out feed/beta.json
//
// Installed apps refuse a feed without a signature they trust, so none is written without the key,
// and what was signed is read back the way they read it (packages/core/src/feed.ts) before it is written.
//
//   --add-to feed/beta.json   add the installers in --dir to the feed that is already published for
//                             this version (the macOS ones come later), and sign it again
//   --replace                 with --add-to: also in the place of other ones that are already in it
//   --sums-only               SHA256SUMS.txt only (GitHub's build: the key never goes there)
//   --passphrase-stdin        the key's passphrase is on standard input (else it is asked for)
//   --trust <public key>      tests only: the key the result is checked against
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values: a } = parseArgs({
  options: {
    dir: { type: 'string' }, channel: { type: 'string' }, version: { type: 'string' },
    'base-url': { type: 'string' }, 'notes-file': { type: 'string' }, out: { type: 'string' },
    mandatory: { type: 'boolean', default: false }, 'min-version': { type: 'string' },
    'key-file': { type: 'string' }, 'add-to': { type: 'string' }, 'sums-only': { type: 'boolean', default: false }, replace: { type: 'boolean', default: false }, 'passphrase-stdin': { type: 'boolean', default: false }, trust: { type: 'string' },
  },
});
for (const k of a['sums-only'] ? ['dir'] : ['dir', 'channel', 'version', 'base-url', 'out', 'key-file']) if (!a[k]) throw new Error(`--${k} is required`);
if (!a['sums-only'] && a.channel !== 'stable' && a.channel !== 'beta') throw new Error('--channel must be stable or beta');
if (a['key-file'] && !fs.existsSync(a['key-file'])) throw new Error(`there is no update signing key at ${a['key-file']} (docs/RELEASING.md)`);
const trusted = a.trust ? { trustedKeys: [a.trust] } : {};

/** This release's installers by their exact names: an older one signed as this version would be installed over and over. */
const INSTALLERS = new Map([
  [`DexterityConnect-Setup-${a.version}.exe`, 'win-x64'],
  [`DexterityConnect-${a.version}-mac-arm64.dmg`, 'mac-arm64'],
  [`DexterityConnect-${a.version}-mac-x64.dmg`, 'mac-x64'],
  [`DexterityConnect-${a.version}.apk`, 'android'],
  // the hub updates itself from its setup (apps/hub/src/hub-update.ts)
  [`DexterityConnectHub-Setup-${a.version}.exe`, 'hub-win-x64'],
]);
/** Release files that are not in the feed: the hub zip (for installing by hand) and the copies without a version. */
const OTHERS = new Set([
  `DexterityConnectHub-${a.version}-win-x64.zip`, 'DexterityConnectHub-win-x64.zip', 'DexterityConnect-Setup.exe',
  'DexterityConnectHub-Setup.exe', 'DexterityConnect-mac-arm64.dmg', 'DexterityConnect-mac-x64.dmg', 'DexterityConnect.apk',
]);

const assets = [];
const sums = [];
for (const file of fs.readdirSync(a.dir).sort()) {
  const full = path.join(a.dir, file);
  if (!fs.statSync(full).isFile()) continue;
  const data = fs.readFileSync(full);
  sums.push(`${crypto.createHash('sha256').update(data).digest('hex')}  ${file}`);
  if (a['sums-only']) continue;
  const platform = INSTALLERS.get(file);
  if (!platform && !OTHERS.has(file) && /\.(exe|dmg|apk|zip)$/i.test(file)) throw new Error(`${file} is not this release's version (${a.version}), or not a name a release uses. Take it out of ${a.dir} and run this again.`);
  if (!platform) continue;
  assets.push({
    platform, file, url: `${a['base-url']}/${encodeURIComponent(file)}`, size: data.length,
    sha512: crypto.createHash('sha512').update(data).digest('base64'),
  });
}
const writeSums = () => fs.writeFileSync(path.join(a.dir, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`);
if (a['sums-only']) { writeSums(); console.log(`SHA256SUMS.txt: ${sums.length} files`); process.exit(0); }
if (!assets.length) throw new Error(`no installers found in ${a.dir}`);
// loaded only now: --sums-only runs on GitHub before anything is installed
const { MAX_FEED_NOTES, parseFeed } = await import('../../packages/core/src/feed.ts');
const { keyIsLocked, signFeed } = await import('../../packages/core/src/feed-sign.ts');
const { readPassphrase } = await import('./passphrase.mjs');
const signingKey = fs.readFileSync(a['key-file'], 'utf8');
const passphrase = keyIsLocked(signingKey) ? await readPassphrase('Passphrase of the update signing key: ', a['passphrase-stdin']) : undefined;
/** Sign it, check it as an installed app would, and only then write it. */
function writeFeed(feed) {
  const signed = signFeed(feed, signingKey, passphrase);
  if (!parseFeed(JSON.parse(JSON.stringify(signed)), trusted)) throw new Error('installed apps would refuse this feed: the signing key is not one they trust (UPDATE_KEYS in packages/core/src/feed.ts), or something in the feed is not valid');
  fs.mkdirSync(path.dirname(a.out), { recursive: true });
  fs.writeFileSync(a.out, `${JSON.stringify(signed, null, 2)}\n`);
  console.log(`feed ${feed.channel} ${feed.version}: ${feed.assets.map((x) => x.platform).join(', ')} (signed)`);
}
if (a['add-to']) {
  // only to a feed that is itself genuine: signing must never vouch for what someone else changed
  const published = parseFeed(JSON.parse(fs.readFileSync(a['add-to'], 'utf8')), trusted);
  if (!published) throw new Error(`${a['add-to']} is not a feed signed with a trusted key, so nothing is added to it`);
  if (published.channel !== a.channel || published.version !== a.version) throw new Error(`the published feed is ${published.channel} ${published.version}, not ${a.channel} ${a.version}: left alone`);
  for (const x of published.assets) {
    if (!a.replace && assets.some((y) => y.platform === x.platform && y.sha512 !== x.sha512)) throw new Error(`the signed feed already has another ${x.platform} build for ${a.version}: left alone (--replace puts this one in its place)`);
  }
  writeFeed({ ...published, assets: [...published.assets.filter((x) => !assets.some((y) => y.platform === x.platform)), ...assets] });
  process.exit(0);
}
if (!assets.some((x) => x.platform === 'hub-win-x64')) console.warn('note: no DexterityConnectHub-Setup-<version>.exe in this release, so hubs will not update themselves to it');

const feed = {
  schema: 1,
  channel: a.channel,
  version: a.version,
  releasedAt: new Date().toISOString(),
  notes: (a['notes-file'] && fs.existsSync(a['notes-file']) ? fs.readFileSync(a['notes-file'], 'utf8').replace(/^\uFEFF/, '').trim() : '').slice(0, MAX_FEED_NOTES),
  ...(a.mandatory ? { mandatory: true } : {}),
  ...(a['min-version'] ? { minVersion: a['min-version'] } : {}),
  assets,
};
writeFeed(feed);
writeSums();
