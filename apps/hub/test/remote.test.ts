// Outside the office: a real gateway (the Cloudflare Worker, run locally in Cloudflare's workerd
// runtime by wrangler), the hub connected to it, and devices that cannot reach the office network.
import { parsePairCode, parseSetupCode } from '@dex/core/remote';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import net from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { spawn, spawnSync } from 'node:child_process';
import { createIdentity } from '@dex/core';
import { HubClient } from '@dex/core/client';
import type { Message } from '@dex/core';
import { newUpdateKey, signFeed } from '@dex/core/updates';
import { office, until, nextEvent, me, send, cleanups } from './office.ts';

let gateway: { url: string; stop: () => Promise<void> } | null = null;
let skip: string | false = false;

before(async () => {
  // the real gateway Worker, in Cloudflare's local runtime, as its own process group we can stop
  const root = path.resolve(import.meta.dirname, '../../gateway');
  // wrangler's own script under this node: the .bin shim is a shell script that Windows cannot spawn
  const bin = path.resolve(import.meta.dirname, '../../../node_modules/wrangler/bin/wrangler.js');
  const win = process.platform === 'win32';
  const port = await deadPort();
  const child = spawn(process.execPath, [bin, 'dev', '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(await deadPort()), '--config', path.join(root, 'wrangler.jsonc'), '--show-interactive-dev-session=false', '--log-level', 'info'],
    { cwd: root, detached: !win, windowsHide: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.on('error', () => { /* reported through 'exit' */ });
  // the whole tree (wrangler and its workerd): a process group here, taskkill /T on Windows
  const stop = async () => { try { if (win) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); else process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } };
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('wrangler did not start in 60 s')), 60_000);
      const seen = (b: Buffer) => { if (/Ready on/.test(b.toString())) { clearTimeout(t); resolve(); } };
      child.stdout!.on('data', seen);
      child.stderr!.on('data', seen);
      child.on('exit', (code) => { clearTimeout(t); reject(new Error(`wrangler exited (${code})`)); });
    });
    child.stdout!.resume(); child.stderr!.resume();
    gateway = { url: `http://127.0.0.1:${port}`, stop };
  } catch (err) {
    await stop();
    skip = `the gateway could not run here: ${(err as Error).message}`;
  }
});
after(async () => {
  // devices and the hub first, so nothing is still knocking on the gateway while it stops
  for (const c of cleanups.splice(0).reverse()) await c();
  await gateway?.stop();
});

/** A port with nothing listening: "the office network is not reachable". */
async function deadPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  const p = (s.address() as net.AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}

async function connected(owner: HubClient) {
  for (let i = 0; i < 100; i++) {
    const v = await owner.request('admin.remote.get');
    if (v.status.connected) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('hub never reached the gateway');
}

const outside = (username: string, hub: { info: { id: string }; fingerprint: string }, port: number, fp = hub.fingerprint) => {
  const identity = createIdentity();
  const c = new HubClient({ identity, account: { username, domain: 'DEX', displayName: username, hostname: `${username}-laptop` } });
  cleanups.push(() => c.disconnect());
  c.connect({ host: '127.0.0.1', port, fp, remote: { url: gateway!.url, hubId: hub.info.id } });
  return { c, identity };
};

test('from outside the office: join, approval, messages both ways, files, and the limits', async (t) => {
  if (skip) { t.skip(skip); return; }
  const { hub, owner } = await office();
  const off = await outside('asha', hub, await deadPort());
  // the gateway is off: nothing to fall back on yet

  await until(off.c, (s) => s.kind === 'offline', 8000);

  const v0 = await owner.request('admin.remote.set', { url: gateway!.url, enabled: true });
  assert.equal(v0.config.enabled, true);
  const view = await connected(owner);
  assert.equal(view.fingerprint, hub.fingerprint);

  // a new laptop at home asks to join through the gateway and waits for approval
  const asha = outside('asha2', hub, await deadPort());

  await until(asha.c, (s) => s.kind === 'pending', 15000);
  const audit = await owner.request('admin.devices');
  assert.ok(audit.some((d) => d.id === asha.identity.deviceId && d.status === 'pending'));
  await owner.request('admin.decide', { deviceId: asha.identity.deviceId, approve: true });

  await until(asha.c, (s) => s.kind === 'ready', 15000);
  assert.equal(asha.c.state.kind === 'ready' && asha.c.state.via, 'remote');
  assert.equal(asha.c.viaGateway, true);
  assert.ok((await owner.request('admin.audit')).some((a) => a.action === 'device.registered' && JSON.stringify(a.detail).includes('internet')), 'the audit log says it came from outside');

  // messages both ways
  const dm = await owner.request('conv.create', { kind: 'direct', members: [me(asha.c)] });
  const got = nextEvent<Message>(asha.c, 'msg.new', (m) => m.convId === dm.id, 8000);
  await send(owner, dm.id, 'Can you check the MTO from home?');
  assert.equal((await got).body, 'Can you check the MTO from home?');
  const back = nextEvent<Message>(owner, 'msg.new', (m) => m.convId === dm.id, 8000);
  await send(asha.c, dm.id, 'On it');
  assert.equal((await back).body, 'On it');

  // files through the encrypted channel, larger than one frame
  const data = new Uint8Array(700_000).map((_, i) => (i * 31) % 251);
  const up = await asha.c.http({ method: 'POST', path: '/files?name=MTO%20rev%20C.xlsx', headers: { authorization: `Bearer ${asha.c.session!.fileToken}`, 'content-length': String(data.length) }, body: data });
  assert.equal(up.status, 200);
  let raw = '';
  for await (const p of up.body) raw += new TextDecoder().decode(p);
  const info = JSON.parse(raw) as { id: string; size: number };
  assert.equal(info.size, data.length);
  const down = await asha.c.http({ method: 'GET', path: `/files/${info.id}?download=1`, headers: { authorization: `Bearer ${asha.c.session!.fileToken}` } });
  assert.equal(down.status, 200);
  const parts: Uint8Array[] = [];
  for await (const p of down.body) parts.push(p);
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  assert.deepEqual(all, data);
  // only files and updates are reachable over HTTP from outside
  const bot = await asha.c.http({ method: 'POST', path: '/api/bot/message', body: new TextEncoder().encode('{}') });
  assert.equal(bot.status, 403);

  // the Control room stays on the office network unless the administrator allows it
  await owner.request('admin.setRole', { userId: me(asha.c), role: 'admin' });
  await assert.rejects(asha.c.request('admin.devices'), /only available on the office network/);
  await owner.request('admin.remote.set', { allowAdmin: true });
  assert.ok(Array.isArray(await asha.c.request('admin.devices')));

  // new devices from outside can be turned off; approved ones keep working
  await owner.request('admin.remote.set', { allowJoin: false });
  const stranger = outside('stranger', hub, await deadPort());

  await until(stranger.c, (s) => s.kind === 'rejected', 15000);
  assert.match(stranger.c.state.kind === 'rejected' ? stranger.c.state.reason : '', /join from the office network/);

  // a device that pinned another hub refuses whatever answers through the gateway
  const wrong = outside('wrong', hub, await deadPort(), 'AA:'.repeat(31) + 'AA');

  await until(wrong.c, (s) => s.kind === 'identity-mismatch', 15000);

  // a person's own phone pairs from outside with their code, even with joins from outside off
  const made = await asha.c.request('pair.create', { kind: 'phone' });
  const pairInfo = parsePairCode(made.code)!;
  assert.equal(pairInfo.url, gateway!.url);
  const pid = createIdentity();
  const phone = new HubClient({ identity: pid, account: { username: 'phone-x', domain: 'PHONE', displayName: 'Phone', hostname: 'Pixel 8' } });
  phone.setPair(pairInfo.token);
  cleanups.push(() => phone.disconnect());
  phone.connect({ host: '127.0.0.1', port: await deadPort(), fp: pairInfo.fp, remote: { url: pairInfo.url!, hubId: pairInfo.hubId } });
  await until(phone, (s) => s.kind === 'ready', 15000);
  assert.equal(me(phone), me(asha.c), 'the phone is Asha');
  assert.equal(phone.viaGateway, true);

  // outside access only from approved networks: a device elsewhere is signed out at once
  await owner.request('admin.policy.set', { outsideNetworks: ['198.51.100.0/24'] });
  await until(phone, (s) => s.kind === 'rejected', 8000);
  assert.match(phone.state.kind === 'rejected' ? phone.state.reason : '', /approved networks/);
  await owner.request('admin.policy.set', { outsideNetworks: [] });

  // turning remote access off disconnects everyone outside at once
  await owner.request('admin.remote.set', { enabled: false });

  await until(asha.c, (s) => s.kind !== 'ready', 8000);
  assert.equal((await owner.request('admin.remote.get')).status.connected, false);
});

test('from outside the office: the update mirror through the gateway (feed, then the build in two ranges)', async (t) => {
  if (skip) { t.skip(skip); return; }
  const key = newUpdateKey();
  // a hub whose mirror already holds a build (the public feed itself is never asked here)
  const { hub, owner, dir } = await office({ updates: { firstCheckDelayMs: 3_600_000, trustedKeys: [key.publicKey] } });
  const apk = new Uint8Array(300_000).map((_, i) => (i * 7) % 253);
  const sha512 = crypto.createHash('sha512').update(apk).digest('base64');
  const version = '0.1.120';
  fs.mkdirSync(path.join(dir, 'updates', 'files', version), { recursive: true });
  fs.writeFileSync(path.join(dir, 'updates', 'files', version, `DexterityConnect-${version}.apk`), apk);
  fs.writeFileSync(path.join(dir, 'updates', 'stable.json'), JSON.stringify(signFeed({
    schema: 1, channel: 'stable', version, releasedAt: '2026-11-19T00:00:00Z', notes: 'Through the gateway',
    assets: [{ platform: 'android', file: `DexterityConnect-${version}.apk`, url: `https://github.com/dexterity-admin/dexterity-connect/releases/download/v${version}/DexterityConnect-${version}.apk`, size: apk.length, sha512 }],
  }, key.privateKey)));
  await owner.request('admin.remote.set', { url: gateway!.url, enabled: true });
  await connected(owner);
  const phone = outside('ravi-phone', hub, await deadPort());
  await until(phone.c, (s) => s.kind === 'pending', 15000);
  await owner.request('admin.decide', { deviceId: phone.identity.deviceId, approve: true });
  await until(phone.c, (s) => s.kind === 'ready', 15000);
  assert.equal(phone.c.viaGateway, true);

  const read = async (r: { body: AsyncIterable<Uint8Array> }) => { const parts: Uint8Array[] = []; for await (const p of r.body) parts.push(p); return Buffer.concat(parts); };
  // the feed, with the hub's own links (no sign-in needed, as on the office network)
  const f = await phone.c.http({ method: 'GET', path: '/updates/stable.json', headers: { 'cache-control': 'no-cache' } });
  assert.equal(f.status, 200);
  const feed = JSON.parse((await read(f)).toString()) as { version: string; assets: Array<{ url: string; sha512: string }> };
  assert.equal(feed.version, version);
  assert.equal(feed.assets[0].url, `/updates/files/${version}/DexterityConnect-${version}.apk`);
  // the build, resumed: the first part, then the rest with a range
  const first = await phone.c.http({ method: 'GET', path: feed.assets[0].url, headers: { range: 'bytes=0-99999' } });
  assert.equal(first.status, 206);
  const a = await read(first);
  const rest = await phone.c.http({ method: 'GET', path: feed.assets[0].url, headers: { range: `bytes=${a.length}-` } });
  assert.equal(rest.status, 206);
  const whole = Buffer.concat([a, await read(rest)]);
  assert.equal(crypto.createHash('sha512').update(whole).digest('base64'), feed.assets[0].sha512);
  // nothing else on the hub is reachable this way, and no path escapes the mirror
  assert.ok([403, 404].includes((await phone.c.http({ method: 'GET', path: '/updates/files/0.1.120/..%2F..%2Fhub.db' })).status));
  assert.equal((await phone.c.http({ method: 'GET', path: '/updates/files/0.1.119/DexterityConnect-0.1.119.apk' })).status, 404);
  assert.equal((await phone.c.http({ method: 'GET', path: '/notify/wait' })).status, 403);
  // a download in flight when the app closes its connection fails at once; it never waits forever
  const inFlight = phone.c.http({ method: 'GET', path: feed.assets[0].url });
  phone.c.disconnect();
  await assert.rejects(async () => { await read(await inFlight); });
  await owner.request('admin.remote.set', { enabled: false });
});

test('from outside the office: a guest joins with the code for outside from the invite, approved at once', async (t) => {
  if (skip) { t.skip(skip); return; }
  const { hub, owner, priya } = await office();
  const space = await owner.request('conv.create', { kind: 'space', name: 'P-12 Client review', members: [me(priya)] });
  const invite = () => owner.request('admin.guests.invite', { spaceIds: [space.id], accessDays: 7, validDays: 3, uses: 1 });
  // no way in from outside yet: only the short code, for the office network
  assert.equal((await invite()).outside, null);

  await owner.request('admin.remote.set', { url: gateway!.url, enabled: true, allowJoin: false });
  await connected(owner);
  assert.equal((await invite()).outside, null, 'new devices may not join from outside: no code that cannot work');

  await owner.request('admin.remote.set', { allowJoin: true });
  const inv = await invite();
  assert.ok(inv.outside, 'a code for outside');
  assert.equal(inv.outside.link, null, 'no browser link until the meeting site, which serves the web app, is set up');
  await owner.request('admin.remote.set', { siteUrl: 'http://127.0.0.1:8788' });
  const withSite = await invite();
  assert.equal(withSite.outside!.link, `${gateway!.url}/app/#${withSite.outside!.code}`);
  await owner.request('admin.remote.set', { siteUrl: null });
  const r = parseSetupCode(inv.outside.code)!;
  assert.deepEqual(r, { url: gateway!.url, hubId: hub.info.id, fp: hub.fingerprint, name: hub.info.name, invite: inv.code });

  // the client engineer, on their own network: the gateway only, the invite from the code
  const guest = new HubClient({ identity: createIdentity(), account: { username: 'ana', domain: 'CLIENTCO', displayName: 'Ana Client', hostname: 'ANA-LAPTOP' } });
  cleanups.push(() => guest.disconnect());
  guest.setInvite(r.invite!);
  guest.connect({ host: '', port: 0, hubId: r.hubId, fp: r.fp, remote: { url: r.url, hubId: r.hubId } });
  await until(guest, (s) => s.kind === 'ready', 15000);
  assert.equal(guest.viaGateway, true);
  const guests = await owner.request('admin.guests.list');
  assert.ok(guests.some((g) => g.user.displayName === 'Ana Client' && g.until), 'a guest, with an end date');

  // in the Space the invite names, talking both ways
  const got = nextEvent<Message>(guest, 'msg.new', (m) => m.convId === space.id, 8000);
  await send(priya, space.id, 'Welcome, Ana. The isometrics are pinned.');
  assert.equal((await got).body, 'Welcome, Ana. The isometrics are pinned.');
  const back = nextEvent<Message>(priya, 'msg.new', (m) => m.convId === space.id, 8000);
  await send(guest, space.id, 'Thanks, reviewing now');
  assert.equal((await back).body, 'Thanks, reviewing now');

  // the code is used up
  const again = new HubClient({ identity: createIdentity(), account: { username: 'bo', domain: 'CLIENTCO', displayName: 'Bo', hostname: 'BO-LAPTOP' } });
  cleanups.push(() => again.disconnect());
  again.setInvite(r.invite!);
  again.connect({ host: '', port: 0, hubId: r.hubId, fp: r.fp, remote: { url: r.url, hubId: r.hubId } });
  await until(again, (s) => s.kind === 'rejected', 15000);
  await owner.request('admin.remote.set', { enabled: false });
});

test('Dexterity VPN: a PC outside reaches the coordinator on the hub\'s PC, and only while an administrator allows it', async (t) => {
  if (skip) { t.skip(skip); return; }
  // a stand-in for `dexvpn coord`: speaks first, answers text with text and packets with packets
  const seen: Array<Record<string, string | string[] | undefined>> = [];
  const heard: string[] = [];
  const coord = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  cleanups.push(() => { for (const c of coord.clients) c.terminate(); coord.close(); });
  await new Promise<void>((r) => coord.on('listening', () => r()));
  coord.on('connection', (ws, req) => {
    seen.push(req.headers);
    ws.send('{"t":"challenge"}');
    ws.on('message', (d, binary) => { if (!binary) heard.push(d.toString()); if (d.toString() === 'bye') ws.close(); else ws.send(d, { binary }); });
  });
  const coordPort = (coord.address() as net.AddressInfo).port;

  const logs: string[] = [];
  const { hub, owner, priya } = await office({ vpn: { port: coordPort, relayPerDay: 4 }, log: (_l, msg, extra) => logs.push(`${msg} ${JSON.stringify(extra ?? {})}`) });
  const v0 = await owner.request('admin.remote.set', { url: gateway!.url, enabled: true });
  assert.equal(v0.config.allowVpn, false, 'off until an administrator switches it on');
  await connected(owner);
  let n = 0;
  const pc = () => {
    const ws = new WebSocket(`${gateway!.url.replace('http', 'ws')}/vpn/${hub.info.id}`, { headers: { 'cf-connecting-ip': `203.0.113.${++n}`, 'x-forwarded-for': '10.9.9.9', 'x-dexvpn-country': 'ZZ' } });
    const got: Array<string | Buffer> = [];
    ws.on('message', (d, binary) => got.push(binary ? d as Buffer : d.toString()));
    ws.on('error', () => { /* the close says why */ });
    return { ws, got, closed: new Promise<{ code: number; reason: string }>((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() }))) };
  };
  const wait = async (what: string, ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`waited for ${what}`); };
  const vpn = async () => (await owner.request('admin.remote.get')).status.vpn!;

  assert.match((await pc().closed).reason, /not switched on/);
  assert.equal(seen.length, 0, 'the coordinator was not touched');
  await assert.rejects(priya.request('admin.remote.set', { allowVpn: true }));

  await owner.request('admin.remote.set', { allowVpn: true });
  await wait('the gateway to confirm the route', async () => (await vpn()).route);
  const a = pc();
  await wait('the coordinator\'s first message', () => a.got.length === 1);
  assert.equal(a.got[0], '{"t":"challenge"}');
  assert.equal(seen[0]['x-forwarded-for'], '203.0.113.2', 'the address the gateway saw, not the PC\'s claim');
  assert.notEqual(seen[0]['x-dexvpn-country'], 'ZZ');
  assert.equal((await vpn()).devices, 1);
  assert.equal((await owner.request('admin.remote.get')).status.devices, 0, 'a VPN PC is not counted as a Connect device');
  a.ws.send('{"t":"enrol","token":"one-time-secret"}');
  a.ws.send(Buffer.from([1, 2, 3]));
  await wait('both answers', () => a.got.length === 3);
  assert.equal(a.got[1], '{"t":"enrol","token":"one-time-secret"}');
  assert.deepEqual(a.got[2], Buffer.from([1, 2, 3]));
  assert.ok(!logs.some((l) => l.includes('one-time-secret')), 'frames never reach the hub\'s log');
  assert.ok(!JSON.stringify(await owner.request('admin.audit')).includes('one-time-secret'));

  // the day's share of relayed packets (4 here: each way counts) used up: packets stop, messages go on
  a.ws.send(Buffer.from([4]));
  a.ws.send(Buffer.from([5]));
  a.ws.send('still here');
  await wait('the text after the packets', () => a.got.includes('still here'));
  assert.equal(a.got.filter((g) => typeof g !== 'string').length, 2);
  assert.equal((await vpn()).relayFull, true);

  // the coordinator hangs up on one PC; Connect's own devices go on as before
  a.ws.send('bye');
  assert.equal((await a.closed).code, 4000);
  await wait('no PC left', async () => (await vpn()).devices === 0);

  // switched off: connected PCs are dropped at once
  const b = pc();
  await wait('a second PC', () => b.got.length === 1);
  await owner.request('admin.remote.set', { allowVpn: false });
  assert.ok([4403, 4404].includes((await b.closed).code));
  assert.ok((await owner.request('admin.audit')).some((x) => x.action === 'remote.set' && JSON.stringify(x.detail).includes('"allowVpn":true')));

  // the coordinator is not running: the PC is told, and the Control room says why
  await owner.request('admin.remote.set', { allowVpn: true });
  for (const c of coord.clients) c.terminate();
  await new Promise<void>((r) => coord.close(() => r()));
  assert.match((await pc().closed).reason, /not running at the office/);
  assert.match((await vpn()).error!, /not running/);
  await owner.request('admin.remote.set', { enabled: false });
});
