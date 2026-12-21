// The desktop updater on a network where GitHub cannot be reached: the build is found and
// downloaded from the office hub through the internet gateway, and a route that fails falls back.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { TunnelRequest, TunnelResponse } from '@dex/core/remote';
import type { UpdateFeed } from '@dex/core/updates';
import { Updater } from '../src/main/updater.ts';

const dirs: string[] = [];
const closers: Array<() => void> = [];
after(() => { for (const c of closers) c(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dexupdater-')); dirs.push(d); return d; };

const exe = crypto.randomBytes(400_000);
const sha = crypto.createHash('sha512').update(exe).digest('base64');
const VERSION = '0.1.120';
const FILE = `DexterityConnect-Setup-${VERSION}.exe`;
const feed = (url: string): UpdateFeed => ({
  schema: 1, channel: 'stable', version: VERSION, releasedAt: '2026-11-19T00:00:00Z', notes: 'Updates on any network',
  assets: [{ platform: 'win-x64', file: FILE, url, size: exe.length, sha512: sha }],
});

/** A port where nothing answers: GitHub, blocked on this network. */
async function deadBase(): Promise<string> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return `http://127.0.0.1:${port}`;
}

/** The hub's mirror as the gateway's channel serves it: ranges, chunks. */
function hubTunnel(opts: { brokenFile?: boolean } = {}) {
  const seen: string[] = [];
  const tunnel = async (req: TunnelRequest): Promise<TunnelResponse> => {
    seen.push(`${req.method} ${req.path}${req.headers?.range ? ` ${req.headers.range}` : ''}`);
    const body = (b: Uint8Array) => (async function* () { for (let o = 0; o < b.length; o += 65536) yield b.subarray(o, o + 65536); })();
    if (req.path === '/updates/stable.json') return { status: 200, headers: {}, body: body(new TextEncoder().encode(JSON.stringify(feed(`/updates/files/${VERSION}/${FILE}`)))) };
    if (req.path === `/updates/files/${VERSION}/${FILE}`) {
      const file = opts.brokenFile ? crypto.randomBytes(exe.length) : exe;
      const m = /^bytes=(\d+)-$/.exec(req.headers?.range ?? '');
      return m ? { status: 206, headers: {}, body: body(file.subarray(Number(m[1]))) } : { status: 200, headers: {}, body: body(file) };
    }
    return { status: 404, headers: {}, body: body(new Uint8Array()) };
  };
  return { tunnel, seen };
}

const make = (o: Partial<ConstructorParameters<typeof Updater>[0]>) => new Updater({
  version: '0.1.108', enabled: true, downloadDir: tmp(), channel: () => 'stable', autoDownload: () => true,
  hub: () => null, platformOverride: 'win-x64', allowHttp: true, beforeInstall: () => {}, quit: () => {}, ...o,
}, null);

test('GitHub blocked, connected through the gateway: found and downloaded from the office hub', async () => {
  const gh = await deadBase();
  const hub = hubTunnel();
  const u = make({ feedBase: gh, mirrorBase: gh, tunnel: () => hub.tunnel });
  await u.check(true);
  assert.equal(u.state.phase, 'ready', u.state.error ?? '');
  assert.equal(u.state.available?.version, VERSION);
  assert.equal(u.state.available?.source, 'hub');
  assert.deepEqual(u.state.checked, [{ source: 'hub-gateway', ok: true }, { source: 'internet', ok: false }, { source: 'mirror', ok: false }]);
  assert.ok(hub.seen.includes(`GET /updates/files/${VERSION}/${FILE}`));
  u.stop();
});

test('nothing answers: a clear error that lists what was tried', async () => {
  const gh = await deadBase();
  const u = make({ feedBase: gh, mirrorBase: gh });
  await u.check(true);
  assert.equal(u.state.phase, 'error');
  assert.match(u.state.error ?? '', /neither the office hub nor the update servers on the internet answered/);
  assert.deepEqual(u.state.checked, [{ source: 'internet', ok: false }, { source: 'mirror', ok: false }]);
  u.stop();
});

test('a broken copy from one route falls back to the next, and only a verified file is kept', async () => {
  // GitHub's feed answers (so its download is tried first) but serves a damaged file; the hub's is good
  const s = http.createServer((req, res) => {
    if (req.url === '/stable.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(feed(`http://127.0.0.1:${(s.address() as AddressInfo).port}/dl/${FILE}`))); return; }
    if (req.url === `/dl/${FILE}`) { res.writeHead(200); res.end(crypto.randomBytes(exe.length)); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  closers.push(() => s.close());
  const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const hub = hubTunnel();
  const lines: string[] = [];
  const u = make({ feedBase: base, mirrorBase: await deadBase(), tunnel: () => hub.tunnel, log: (m, e) => lines.push(`${m} ${JSON.stringify(e ?? {})}`) });
  await u.check(true);
  assert.equal(u.state.phase, 'ready', u.state.error ?? '');
  assert.ok(lines.some((l) => /trying the next source/.test(l) && /internet/.test(l) && /integrity/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /update downloaded/.test(l) && /hub-gateway/.test(l)));
  const file = path.join((u as unknown as { opts: { downloadDir: string } }).opts.downloadDir, FILE);
  assert.deepEqual(fs.readFileSync(file), exe);
  u.stop();
});

test('every route broken: the download fails with the last reason and no file is left to install', async () => {
  const gh = await deadBase();
  const hub = hubTunnel({ brokenFile: true });
  const u = make({ feedBase: gh, mirrorBase: gh, tunnel: () => hub.tunnel });
  await u.check(true);
  assert.equal(u.state.phase, 'error');
  assert.match(u.state.error ?? '', /integrity check/);
  assert.equal(u.install(false), false);
  u.stop();
});

// ---- a build downloaded earlier goes in at the next start (Windows ending the app is not a quit)
type Launch = { file: string; args: string[] };
async function downloaded(o: Partial<ConstructorParameters<typeof Updater>[0]> = {}) {
  const downloadDir = tmp();
  const launched: Launch[] = [];
  let quits = 0;
  const again = (more: typeof o = {}) => make({ downloadDir, launch: (file, args) => { launched.push({ file, args }); }, quit: () => { quits++; }, ...o, ...more });
  const u = again({ tunnel: () => hubTunnel().tunnel, feedBase: await deadBase(), mirrorBase: await deadBase() });
  await u.check(true);
  assert.equal(u.state.phase, 'ready', u.state.error ?? '');
  return { downloadDir, launched, again, quits: () => quits, setup: path.join(downloadDir, FILE) };
}

test('an update nobody clicked is installed at the next start, once', async () => {
  const d = await downloaded();
  const next = d.again();
  assert.equal(await next.resume({ installNow: true }), true);
  assert.deepEqual(d.launched, [{ file: d.setup, args: ['/S', '--updated', '--force-run'] }]);
  assert.equal(d.quits(), 1);
  // the setup failed and the old version starts again: it opens, with the update still offered
  const after = d.again();
  assert.equal(await after.resume({ installNow: true }), false);
  assert.equal(after.state.phase, 'ready');
  assert.equal(after.state.available?.version, VERSION);
  assert.equal(d.launched.length, 1);
  after.install(true);
  assert.equal(d.launched.length, 2);
});

test('started for a link: the update waits, and its file is kept for the start after', async () => {
  const d = await downloaded();
  const link = d.again();
  assert.equal(await link.resume({ installNow: false }), false);
  assert.equal(link.state.phase, 'ready');
  link.start();
  await new Promise((r) => setTimeout(r, 100));
  link.stop();
  assert.ok(fs.existsSync(d.setup));
  assert.equal(await d.again().resume({ installNow: true }), true);
});

test('an install at quit that was cut short is tried again at the next start; a refused one is not', async () => {
  const cut = await downloaded();
  const c = cut.again();
  await c.resume({ installNow: false });
  c.installOnQuit();
  assert.deepEqual(cut.launched[0].args, ['/S', '--updated']);
  assert.equal(await cut.again().resume({ installNow: true }), true);

  const no = await downloaded();
  assert.equal(await no.again().resume({ installNow: false, declined: true }), false);
  assert.equal(await no.again().resume({ installNow: true }), false);
  assert.equal(no.launched.length, 0);
});

test('a downloaded build is left alone when it is installed already, changed, or from a channel no longer chosen', async () => {
  const done = await downloaded();
  const now = done.again({ version: VERSION });
  assert.equal(await now.resume({ installNow: true }), false);
  assert.equal(now.state.phase, 'idle');
  now.start();
  await new Promise((r) => setTimeout(r, 100));
  now.stop();
  assert.deepEqual(fs.readdirSync(done.downloadDir), []);

  const changed = await downloaded();
  fs.appendFileSync(changed.setup, 'x');
  assert.equal(await changed.again().resume({ installNow: true }), false);

  const beta = await downloaded();
  const record = path.join(beta.downloadDir, 'ready.json');
  fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(fs.readFileSync(record, 'utf8')), channel: 'beta' }));
  assert.equal(await beta.again().resume({ installNow: true }), false);
  assert.equal(await beta.again({ channel: () => 'beta' }).resume({ installNow: true }), true);
  assert.equal(changed.launched.length + done.launched.length, 0);
});

test('on a Mac the update waits for a click or a quit, which a shutdown is there', async () => {
  const d = await downloaded();
  const mac = d.again({ platformOverride: 'mac-arm64' });
  assert.equal(await mac.resume({ installNow: true }), false);
  assert.equal(mac.state.phase, 'ready');
});
