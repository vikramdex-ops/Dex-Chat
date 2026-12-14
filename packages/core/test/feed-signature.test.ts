// The update feed's signature (launch audit H1): only a feed signed with a trusted key is ever an
// update, whatever else about it is right; every field that decides what is installed is covered;
// an asset's URL is not, and changing it cannot do harm; apps from before signatures still read it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { checkSources, fetchFeed, newUpdateKey, parseFeed, pickUpdate, publicKeyOf, signFeed, UPDATE_KEYS } from '../src/updates.ts';
import type { UnsignedFeed, UpdateFeed } from '../src/updates.ts';

const key = newUpdateKey();
const other = newUpdateKey();
const keys = { trustedKeys: [key.publicKey] };
const sha = (s: string) => crypto.createHash('sha512').update(s).digest('base64');
const GH = 'https://github.com/dexterity-admin/dexterity-connect/releases/download/v0.1.200';
const plain: UnsignedFeed = {
  schema: 1, channel: 'stable', version: '0.1.200', releasedAt: '2026-12-14T00:00:00.000Z', notes: '- Safer updates \u2013 \u0905\u092a\u0921\u0947\u091f',
  minVersion: '0.1.100',
  assets: [
    { platform: 'win-x64', file: 'DexterityConnect-Setup-0.1.200.exe', url: `${GH}/DexterityConnect-Setup-0.1.200.exe`, size: 1000, sha512: sha('exe') },
    { platform: 'android', file: 'DexterityConnect-0.1.200.apk', url: `${GH}/DexterityConnect-0.1.200.apk`, size: 900, sha512: sha('apk') },
  ],
};
const signed = signFeed(plain, key.privateKey);
/** As it travels: through JSON. */
const sent = (f: unknown) => JSON.parse(JSON.stringify(f)) as unknown;

test('a signed feed is read; an unsigned or wrongly signed one is not', () => {
  assert.equal(parseFeed(sent(signed), keys)?.version, '0.1.200');
  assert.equal(parseFeed(sent(plain), keys), null, 'no signature');
  for (const signature of ['', null, 5, 'AAAA', `${'A'.repeat(86)}==`, `${signed.signature[0] === 'A' ? 'B' : 'A'}${signed.signature.slice(1)}`, [signed.signature]]) {
    assert.equal(parseFeed(sent({ ...plain, signature }), keys), null, JSON.stringify(signature));
  }
  assert.equal(parseFeed(sent(signFeed(plain, other.privateKey)), keys), null, "someone else's key");
});

test('without keys given, only the built-in ones count, and no keys at all means nothing is trusted', () => {
  assert.equal(parseFeed(sent(signed)), null);
  assert.equal(parseFeed(sent(signed), { trustedKeys: [] }), null);
  assert.equal(parseFeed(sent(signed), { trustedKeys: ['', 'not a key', 'AAAA'] }), null);
  // an all-zero key (and other small-order points) verifies made-up signatures in lax implementations
  assert.equal(parseFeed(sent({ ...plain, signature: Buffer.alloc(64).toString('base64') }), { trustedKeys: [Buffer.alloc(32).toString('base64')] }), null);
  // the built-in list is real keys, not a placeholder
  assert.ok(UPDATE_KEYS.length >= 1);
  for (const k of UPDATE_KEYS) assert.ok(/^[A-Za-z0-9+/]{43}=$/.test(k) && crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(k, 'base64').toString('base64url') }, format: 'jwk' }), k);
});

test('during a key change a feed signed with either key is read', () => {
  const both = { trustedKeys: [key.publicKey, other.publicKey] };
  assert.ok(parseFeed(sent(signed), both));
  assert.ok(parseFeed(sent(signFeed(plain, other.privateKey)), both));
});

test('every field that decides what is installed is covered', () => {
  const a = signed.assets;
  const changed: Record<string, Partial<Record<keyof UpdateFeed, unknown>>> = {
    channel: { channel: 'beta' },
    version: { version: '0.1.201' },
    releasedAt: { releasedAt: '2027-01-01T00:00:00.000Z' },
    notes: { notes: 'Install this at once' },
    'mandatory on': { mandatory: true },
    minVersion: { minVersion: '0.1.199' },
    'minVersion gone': { minVersion: undefined },
    platform: { assets: [{ ...a[0], platform: 'hub-win-x64' }, a[1]] },
    file: { assets: [{ ...a[0], file: 'other.exe' }, a[1]] },
    size: { assets: [{ ...a[0], size: 1001 }, a[1]] },
    sha512: { assets: [{ ...a[0], sha512: sha('evil') }, a[1]] },
    'asset gone': { assets: [a[0]] },
    'asset added': { assets: [...a, { ...a[0], platform: 'mac-arm64' }] },
    'asset of an unknown platform added': { assets: [...a, { ...a[0], platform: 'linux-x64' }] },
    order: { assets: [a[1], a[0]] },
  };
  for (const [what, patch] of Object.entries(changed)) assert.equal(parseFeed(sent({ ...signed, ...patch }), keys), null, what);
});

test('a changed URL keeps the signature, and can only fail the download', () => {
  const at = (url: string) => parseFeed(sent({ ...signed, assets: signed.assets.map((x) => ({ ...x, url })) }), keys);
  // the hub's mirror does this, and the hash still says which file it must be
  const hub = at('/updates/files/0.1.200/DexterityConnect-Setup-0.1.200.exe');
  assert.equal(hub?.assets[0].sha512, sha('exe'));
  assert.equal(hub?.assets[0].file, 'DexterityConnect-Setup-0.1.200.exe', 'the name it is saved under is signed');
  for (const url of ['javascript:alert(1)', 'file:///C:/Windows/System32/calc.exe', '\\\\server\\share\\x.exe', 'http://plain/x.exe', '']) assert.equal(at(url), null, url);
  // a hub route is only ever a build's path on the hub, an internet route only ever https
  for (const url of ['/updates/files/0.1.200/..', '/files/01ABC', '//evil.example/x.exe', '/updates/../x']) {
    const f = at(url);
    if (f) assert.equal(pickUpdate('0.1.150', [{ source: 'hub-lan', reachable: true, feeds: [f] }, { source: 'internet', reachable: true, feeds: [f] }], 'win-x64'), null, url);
  }
});

test('a feed is kept whole when written down and read again, also with a platform from the future', () => {
  const future = signFeed({ ...plain, assets: [...plain.assets, { ...plain.assets[0], platform: 'linux-x64' as never, file: 'DexterityConnect-0.1.200.AppImage' }] }, key.privateKey);
  const once = parseFeed(sent(future), keys);
  assert.equal(once?.assets.length, 3);
  assert.deepEqual(parseFeed(sent(once), keys), once);
  // fields it does not know are ignored, and do not stop it
  assert.ok(parseFeed(sent({ ...signed, rollout: 10 }), keys));
});

test('file names that are folders or paths are refused even when signed', () => {
  for (const file of ['..', '.', '.hidden', '../evil.exe', 'a/b.exe', 'C:\\x.exe', '']) {
    assert.equal(parseFeed(sent(signFeed({ ...plain, assets: [{ ...plain.assets[0], file }] }, key.privateKey)), keys), null, file);
  }
});

test('a feed signed for beta is never used as stable, from any source', async () => {
  const beta = signFeed({ ...plain, channel: 'beta' }, key.privateKey);
  const r = await checkSources({ internet: async () => beta, mirror: async (ch) => (ch === 'beta' ? beta : null) }, ['stable']);
  assert.deepEqual(r.map((x) => x.feeds.length), [0, 0]);
  const both = await checkSources({ internet: async (ch) => (ch === 'beta' ? beta : signed) }, ['stable', 'beta']);
  assert.deepEqual(both[0].feeds.map((f) => f.channel), ['stable', 'beta']);
});

test('a feed fetched over the network is checked the same way', async () => {
  let body: unknown = plain;
  const s = http.createServer((_req, res) => { res.end(JSON.stringify(body)); });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/stable.json`;
  try {
    assert.equal(await fetchFeed(url, keys), null, 'unsigned');
    body = signed;
    assert.equal((await fetchFeed(url, keys))?.version, '0.1.200');
    assert.equal(await fetchFeed(url), null, 'signed, but not with the built-in key');
  } finally { s.close(); }
});

test('the check works where the phone runs it: no Buffer', () => {
  const g = globalThis as { Buffer?: unknown };
  const saved = g.Buffer;
  const json = JSON.stringify(signed), bad = JSON.stringify({ ...signed, version: '0.1.201' });
  g.Buffer = undefined;
  try {
    assert.ok(parseFeed(JSON.parse(json), keys));
    assert.equal(parseFeed(JSON.parse(bad), keys), null);
  } finally { g.Buffer = saved; }
});

/** parseFeed() as it is in every app installed before signed feeds (0.1.26121119 and older), word for word. */
function parseFeedBefore(value: unknown, opts: { allowHttp?: boolean } = {}): UnsignedFeed | null {
  const VERSION_RE = /^\d+(\.\d+){1,3}$/;
  const SHA512_RE = /^[A-Za-z0-9+/]{86}==$/;
  if (!value || typeof value !== 'object') return null;
  const f = value as Record<string, unknown>;
  if (f.schema !== 1 || (f.channel !== 'stable' && f.channel !== 'beta')) return null;
  if (typeof f.version !== 'string' || !VERSION_RE.test(f.version)) return null;
  if (!Array.isArray(f.assets)) return null;
  const platforms = ['win-x64', 'mac-arm64', 'mac-x64', 'android', 'hub-win-x64'];
  const assets: UnsignedFeed['assets'] = [];
  for (const a of f.assets as Array<Record<string, unknown>>) {
    if (!a || !platforms.includes(a.platform as string)) continue;
    if (typeof a.file !== 'string' || !/^[\w.\-]+$/.test(a.file)) continue;
    if (typeof a.url !== 'string' || !(opts.allowHttp ? /^(https?:\/\/|\/)/ : /^(https:\/\/|\/)/).test(a.url)) continue;
    if (typeof a.size !== 'number' || a.size <= 0) continue;
    if (typeof a.sha512 !== 'string' || !SHA512_RE.test(a.sha512)) continue;
    assets.push({ platform: a.platform as never, file: a.file, url: a.url, size: a.size, sha512: a.sha512 });
  }
  return {
    schema: 1,
    channel: f.channel,
    version: f.version,
    releasedAt: typeof f.releasedAt === 'string' ? f.releasedAt : '',
    notes: typeof f.notes === 'string' ? f.notes.slice(0, 20000) : '',
    mandatory: f.mandatory === true,
    minVersion: typeof f.minVersion === 'string' && VERSION_RE.test(f.minVersion) ? f.minVersion : undefined,
    assets,
  };
}

test("changeover: today's installed apps take the first signed release, from GitHub or an old hub", () => {
  const old = parseFeedBefore(sent(signed));
  assert.equal(old?.version, '0.1.200');
  assert.deepEqual(old?.assets, plain.assets, 'every build is offered as before');
  // an old hub mirrors what it parsed and serves that to old apps
  assert.equal(parseFeedBefore(sent(old))?.assets.length, 2);
});

test('changeover: a new app at an old hub (its mirror lost the signature) uses the internet', async () => {
  const stripped = sent({ ...parseFeedBefore(sent(signed)), assets: plain.assets.map((a) => ({ ...a, url: `/updates/files/0.1.200/${a.file}` })) });
  const results = await checkSources({ 'hub-lan': async () => parseFeed(stripped, keys), internet: async () => parseFeed(sent(signed), keys) }, ['stable']);
  assert.deepEqual(results.map((r) => [r.source, r.reachable, r.feeds.length]), [['hub-lan', true, 0], ['internet', true, 1]]);
  const pick = pickUpdate('0.1.150', results, 'win-x64');
  assert.equal(pick?.source, 'internet');
  assert.deepEqual(pick?.routes.map((r) => r.route), ['internet']);
});

test('the key script and the apps agree on the public key', () => {
  assert.equal(publicKeyOf(key.privateKey), key.publicKey);
  assert.throws(() => publicKeyOf('not a key'), (e: Error) => /not a private key file/.test(e.message) && !/not a key/.test(e.message));
  assert.throws(() => publicKeyOf(crypto.generateKeyPairSync('x25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()), /not an Ed25519 key/);
});
