import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createIdentity } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { downloadVerified, fetchFeed, newUpdateKey, signFeed } from '@dex/core/updates';
import type { UnsignedFeed, UpdateAsset } from '@dex/core/updates';
import { Hub } from '../src/hub.ts';

const dirs: string[] = [];
const closers: Array<() => unknown> = [];
after(async () => { for (const c of closers.reverse()) await c(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dexmirror-')); dirs.push(d); return d; };

/** These tests' own signing key, which the hubs here are told to trust. */
const key = newUpdateKey();
const trustedKeys = [key.publicKey];
const sha = (b: Buffer) => crypto.createHash('sha512').update(b).digest('base64');

/** Stands in for the public release feed on GitHub. */
async function publicFeed() {
  const files = new Map<string, Buffer>();
  const feeds = new Map<string, UnsignedFeed>();
  const hits: string[] = [];
  const s = http.createServer((req, res) => {
    const url = req.url ?? '';
    hits.push(url);
    const feed = feeds.get(url);
    if (feed) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(feed)); return; }
    const f = files.get(url);
    if (f) { res.writeHead(200); res.end(f); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  closers.push(() => s.close());
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  return {
    base, files, feeds, hits,
    publish(channel: 'stable' | 'beta', version: string, opts: { tamper?: boolean } = {}) {
      const exe = crypto.randomBytes(50_000);
      const apk = crypto.randomBytes(30_000);
      files.set(`/dl/${version}/setup.exe`, opts.tamper ? crypto.randomBytes(50_000) : exe);
      files.set(`/dl/${version}/app.apk`, apk);
      feeds.set(`/${channel}.json`, signFeed({
        schema: 1, channel, version, releasedAt: new Date().toISOString(), notes: `Build ${version}`,
        assets: [
          { platform: 'win-x64', file: `DexterityConnect-Setup-${version}.exe`, url: `${base}/dl/${version}/setup.exe`, size: exe.length, sha512: sha(exe) },
          { platform: 'android', file: `DexterityConnect-${version}.apk`, url: `${base}/dl/${version}/app.apk`, size: apk.length, sha512: sha(apk) },
        ],
      }, key.privateKey));
      return { exe, apk };
    },
  };
}

async function hubWith(feed: { base: string }, dataDir = tmp()) {
  const hub = new Hub({
    dataDir, port: 0, host: '127.0.0.1', discoveryPort: false, name: 'Mirror Hub',
    updates: { feedUrls: { stable: `${feed.base}/stable.json`, beta: `${feed.base}/beta.json` }, firstCheckDelayMs: 10_000_000, allowHttp: true, trustedKeys },
  });
  await hub.start();
  closers.push(() => hub.stop());
  return hub;
}

test('the hub mirrors new builds and serves them to the LAN over pinned TLS', async () => {
  const feed = await publicFeed();
  const { exe } = feed.publish('stable', '0.1.20');
  const hub = await hubWith(feed);
  const base = `https://127.0.0.1:${hub.port}`;
  const pin = { pinnedFingerprint: hub.fingerprint, trustedKeys };

  await assert.rejects(fetchFeed(`${base}/updates/stable.json`, pin), /HTTP 404/);
  await hub.mirror!.refresh();
  assert.equal(hub.mirror!.status.lastError, null);
  assert.equal(hub.mirror!.status.channels.stable?.version, '0.1.20');

  const local = await fetchFeed(`${base}/updates/stable.json`, pin);
  assert.equal(local?.version, '0.1.20');
  const asset = local!.assets.find((a) => a.platform === 'win-x64')!;
  assert.equal(asset.url, '/updates/files/0.1.20/DexterityConnect-Setup-0.1.20.exe');

  // a PC downloads it from the hub, resuming a partial copy
  const dest = path.join(tmp(), 'setup.exe');
  fs.writeFileSync(`${dest}.part`, exe.subarray(0, 20_000));
  await downloadVerified(`${base}${asset.url}`, dest, asset, pin);
  assert.deepEqual(fs.readFileSync(dest), exe);

  // a different certificate is refused
  await assert.rejects(fetchFeed(`${base}/updates/stable.json`, { pinnedFingerprint: '00:11' }), /unexpected certificate/);
  // path traversal goes nowhere
  const r = await new Promise<number>((resolve) => {
    https_get(`${base}/updates/files/0.1.20/..%2F..%2Fhub.db`, resolve);
  });
  assert.equal(r, 404);
});

import https from 'node:https';
function https_get(url: string, done: (status: number) => void) {
  https.get(url, { rejectUnauthorized: false }, (res) => { res.resume(); done(res.statusCode ?? 0); });
}

test('newer releases replace older ones, and tampered builds are never served', async () => {
  const feed = await publicFeed();
  feed.publish('stable', '0.1.20');
  const hub = await hubWith(feed);
  await hub.mirror!.refresh();
  const filesDir = path.join(hub.mirror!['dir' as never] as string, 'files');
  assert.deepEqual(fs.readdirSync(filesDir), ['0.1.20']);

  feed.publish('stable', '0.1.21', { tamper: true });
  await hub.mirror!.refresh();
  assert.match(hub.mirror!.status.lastError ?? '', /integrity check/);
  assert.equal(hub.mirror!.readManifest('stable')?.version, '0.1.20', 'keeps serving the last good build');

  feed.publish('stable', '0.1.22');
  feed.publish('beta', '0.1.23');
  await hub.mirror!.refresh();
  assert.equal(hub.mirror!.status.lastError, null);
  assert.deepEqual(fs.readdirSync(filesDir).sort(), ['0.1.22', '0.1.23']);
});

test('administrators can see mirror status and trigger a check', async () => {
  const feed = await publicFeed();
  feed.publish('beta', '0.1.30');
  const hub = await hubWith(feed);
  const c = new HubClient({ identity: createIdentity(), account: { username: 'vikram', domain: 'DEX', displayName: 'Vikram', hostname: 'PC1' } });
  closers.push(() => c.disconnect());
  c.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
  await new Promise<void>((r) => { const on = () => { if (c.state.kind === 'ready') { c.off('state', on); r(); } }; c.on('state', on); });
  const before = await c.request('admin.updates');
  assert.equal(before.enabled, true);
  assert.equal(before.channels.beta, undefined);
  await c.request('admin.updates', { refresh: true });
  await hub.mirror!.refresh();
  const afterStatus = await c.request('admin.updates');
  assert.equal(afterStatus.channels.beta?.version, '0.1.30');
});

test('a feed that is not signed with a trusted key, or is signed for the other channel, is not mirrored', async () => {
  const feed = await publicFeed();
  feed.publish('stable', '0.1.40');
  const good = feed.feeds.get('/stable.json')!;
  const { signature: _s, ...unsigned } = good as UnsignedFeed & { signature: string };
  const hub = await hubWith(feed);
  for (const bad of [unsigned, signFeed(unsigned, newUpdateKey().privateKey), { ...good, notes: 'changed on the way' }, signFeed({ ...unsigned, channel: 'beta' }, key.privateKey)]) {
    feed.feeds.set('/stable.json', bad);
    await hub.mirror!.refresh();
    assert.equal(hub.mirror!.localFeed('stable'), null);
  }
  assert.ok(!feed.hits.some((u) => u.startsWith('/dl/')), 'nothing was even downloaded');
  feed.feeds.set('/stable.json', good);
  await hub.mirror!.refresh();
  assert.equal(hub.mirror!.localFeed('stable')?.version, '0.1.40');
});

test('what the hub serves still carries the signature, so the apps can check it', async () => {
  const feed = await publicFeed();
  feed.publish('stable', '0.1.41');
  // a build the hub does not keep (its own setup): still in the signed list, with its own address
  const hubSetup: UpdateAsset = { platform: 'hub-win-x64', file: 'DexterityConnectHub-Setup-0.1.41.exe', url: 'https://example.invalid/hub.exe', size: 5, sha512: sha(Buffer.from('setup')) };
  const f = feed.feeds.get('/stable.json')!;
  feed.feeds.set('/stable.json', signFeed({ ...f, assets: [...f.assets, hubSetup] }, key.privateKey));
  const hub = await hubWith(feed);
  await hub.mirror!.refresh();
  const url = `https://127.0.0.1:${hub.port}/updates/stable.json`;
  const got = await fetchFeed(url, { pinnedFingerprint: hub.fingerprint, trustedKeys });
  assert.deepEqual(got?.assets.map((a) => a.url), ['/updates/files/0.1.41/DexterityConnect-Setup-0.1.41.exe', '/updates/files/0.1.41/DexterityConnect-0.1.41.apk', 'https://example.invalid/hub.exe']);
  assert.equal(await fetchFeed(url, { pinnedFingerprint: hub.fingerprint }), null, 'an app with other keys does not take it');
});

test('changeover: a copy stored by a hub from before signatures counts as none, and is made again', async () => {
  const feed = await publicFeed();
  const { exe, apk } = feed.publish('stable', '0.1.50');
  const { signature: _s, ...stored } = feed.feeds.get('/stable.json') as UnsignedFeed & { signature: string };
  // as the older hub left it: the manifest without the signature, and the builds
  const data = tmp();
  const files = path.join(data, 'updates', 'files', '0.1.50');
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(path.join(data, 'updates', 'stable.json'), JSON.stringify(stored, null, 2));
  fs.writeFileSync(path.join(files, 'DexterityConnect-Setup-0.1.50.exe'), exe);
  fs.writeFileSync(path.join(files, 'DexterityConnect-0.1.50.apk'), apk);
  const hub = await hubWith(feed, data);
  assert.equal(hub.mirror!.status.channels.stable, undefined);
  assert.equal(hub.mirror!.localFeed('stable'), null, 'not offered to anyone');
  await hub.mirror!.refresh();
  assert.equal(hub.mirror!.status.lastError, null);
  assert.equal(hub.mirror!.localFeed('stable')?.version, '0.1.50', 'the same version, now with its signature');
  assert.ok(!feed.hits.some((u) => u.startsWith('/dl/')), 'the builds already there are used');
});

test('the macOS installers, added to a release later, reach the mirror too', async () => {
  const feed = await publicFeed();
  feed.publish('stable', '0.1.60');
  const hub = await hubWith(feed);
  await hub.mirror!.refresh();
  const dmg = crypto.randomBytes(20_000);
  feed.files.set('/dl/0.1.60/mac.dmg', dmg);
  const f = feed.feeds.get('/stable.json')!;
  feed.feeds.set('/stable.json', signFeed({ ...f, assets: [...f.assets, { platform: 'mac-arm64', file: 'DexterityConnect-0.1.60-mac-arm64.dmg', url: `${feed.base}/dl/0.1.60/mac.dmg`, size: dmg.length, sha512: sha(dmg) }] }, key.privateKey));
  await hub.mirror!.refresh();
  assert.equal(hub.mirror!.localFeed('stable')?.assets.find((a) => a.platform === 'mac-arm64')?.url, '/updates/files/0.1.60/DexterityConnect-0.1.60-mac-arm64.dmg');
});

test('an older feed, though signed, does not replace a newer one or delete its builds', async () => {
  const feed = await publicFeed();
  feed.publish('stable', '0.1.29');
  const before = feed.feeds.get('/stable.json')!;
  feed.publish('stable', '0.1.30');
  const hub = await hubWith(feed);
  await hub.mirror!.refresh();
  feed.feeds.set('/stable.json', before);
  // the other channel is still looked at
  feed.publish('beta', '0.1.31');
  await hub.mirror!.refresh();
  assert.equal(hub.mirror!.readManifest('stable')?.version, '0.1.30');
  assert.equal(hub.mirror!.readManifest('beta')?.version, '0.1.31');
  const filesDir = path.join(hub.mirror!['dir' as never] as string, 'files');
  assert.deepEqual(fs.readdirSync(filesDir).sort(), ['0.1.30', '0.1.31']);
});

test('a download that is not finished is never served', async () => {
  const feed = await publicFeed();
  feed.publish('stable', '0.1.32');
  const hub = await hubWith(feed);
  await hub.mirror!.refresh();
  const dir = path.join(hub.mirror!['dir' as never] as string, 'files', '0.1.32');
  fs.writeFileSync(path.join(dir, 'DexterityConnect-Setup-0.1.32.exe.part'), 'half of it');
  const get = (name: string) => new Promise<number>((resolve, reject) => {
    https.get({ host: '127.0.0.1', port: hub.port, path: `/updates/files/0.1.32/${name}`, rejectUnauthorized: false, agent: false }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', reject);
  });
  // Windows opens the same file whatever the case, and without the dots at the end
  for (const n of ['.part', '.PART', '.part.', '.part..']) assert.equal(await get(`DexterityConnect-Setup-0.1.32.exe${n}`), 404, n);
  assert.equal(await get('DexterityConnect-Setup-0.1.32.exe'), 200);
});

test('builds are fetched only from where releases are kept', async () => {
  const feed = await publicFeed();
  feed.publish('stable', '0.1.33');
  // the address is not signed: whoever can change the feed can write any there
  const f = feed.feeds.get('/stable.json')!;
  feed.feeds.set('/stable.json', { ...f, assets: f.assets.map((a) => ({ ...a, url: a.url.replace('http:', 'https:') })) });
  const hub = new Hub({
    dataDir: tmp(), port: 0, host: '127.0.0.1', discoveryPort: false, name: 'Mirror Hub',
    updates: { feedUrls: { stable: `${feed.base}/stable.json`, beta: `${feed.base}/beta.json` }, firstCheckDelayMs: 10_000_000, trustedKeys },
  });
  await hub.start();
  closers.push(() => hub.stop());
  await hub.mirror!.refresh();
  assert.match(hub.mirror!.status.lastError ?? '', /127\.0\.0\.1:\d+ is not where releases are kept/);
  assert.equal(hub.mirror!.localFeed('stable'), null);
});
