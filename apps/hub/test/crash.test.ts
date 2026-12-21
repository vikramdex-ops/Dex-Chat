// One request must never stop the hub (launch audit C2). A file that is a folder, goes missing or
// cannot be read, a client that hangs up, a body nobody expected: the request fails, the hub stays.
// node:test fails a test on any uncaught exception or unhandled rejection, so each test also waits
// a moment after the bad request and then asks /health.
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { APP_ID } from '@dex/core';
import { HubAnnouncer } from '@dex/core/discovery';
import WebSocket from 'ws';
import { Hub } from '../src/hub.ts';
import { Llm } from '../src/llm.ts';
import { RemoteGateway } from '../src/remote.ts';
import { sendFile } from '../src/send-file.ts';
import { me, office } from './office.ts';

const dirs: string[] = [];
const closers: Array<() => unknown> = [];
after(async () => { for (const c of closers.reverse()) await c(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dexcrash-')); dirs.push(d); return d; };
const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));

interface Answer { status: number; body: Buffer; complete: boolean; headers: http.IncomingHttpHeaders }
/** The path goes out exactly as written (a URL object would fold ".." away). */
function ask(port: number, p: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, path: p, method: o.method ?? 'GET', headers: o.headers, rejectUnauthorized: false, agent: false }, (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('error', () => {});
      res.on('close', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts), complete: res.complete, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(o.body);
  });
}
const healthy = async (port: number) => { await settle(); assert.equal((await ask(port, '/health')).status, 200, 'the hub is still there'); };

async function plainHub() {
  const dir = tmp();
  const hub = new Hub({ dataDir: dir, port: 0, host: '127.0.0.1', discoveryPort: false, hubUpdate: false, holidaySeed: false, updates: { firstCheckDelayMs: 10_000_000 } });
  await hub.start();
  closers.push(() => hub.stop());
  const files = path.join(dir, 'updates', 'files', '0.1.1');
  fs.mkdirSync(files, { recursive: true });
  return { hub, dir, files };
}

test('a path that names a folder is not found, whatever the method: no sign-in, no crash', async () => {
  const { hub, files } = await plainHub();
  fs.mkdirSync(path.join(files, 'folder.exe'));
  fs.writeFileSync(path.join(files, 'app.apk'), 'ten bytes!');
  for (const name of ['..', '.', '...', '.part', 'folder.exe', 'NUL', 'gone.exe']) {
    for (const o of [{}, { method: 'HEAD' }, { headers: { range: 'bytes=0-' } }, { headers: { range: 'bytes=0-0' }, method: 'HEAD' }]) {
      assert.equal((await ask(hub.port, `/updates/files/0.1.1/${name}`, o)).status, 404, `${JSON.stringify(o)} ${name}`);
    }
  }
  // and a real file is still served: whole, in part, HEAD, and a range past its end
  const whole = await ask(hub.port, '/updates/files/0.1.1/app.apk');
  assert.deepEqual([whole.status, whole.body.toString(), whole.headers['accept-ranges']], [200, 'ten bytes!', 'bytes']);
  const part = await ask(hub.port, '/updates/files/0.1.1/app.apk', { headers: { range: 'bytes=4-' } });
  assert.deepEqual([part.status, part.body.toString(), part.headers['content-range']], [206, 'bytes!', 'bytes 4-9/10']);
  const head = await ask(hub.port, '/updates/files/0.1.1/app.apk', { method: 'HEAD' });
  assert.deepEqual([head.status, head.body.length, head.headers['content-length']], [200, 0, '10']);
  assert.equal((await ask(hub.port, '/updates/files/0.1.1/app.apk', { headers: { range: 'bytes=10-' } })).status, 416);
  await healthy(hub.port);
});

test('a speech model file that is a folder is not found', async () => {
  const { hub, dir } = await plainHub();
  fs.mkdirSync(path.join(dir, 'speech-models', 'flex', 'model.onnx'), { recursive: true });
  for (const o of [{}, { method: 'HEAD' }, { headers: { range: 'bytes=0-' } }]) assert.equal((await ask(hub.port, '/speech-models/flex/model.onnx', o)).status, 404);
  assert.equal((await ask(hub.port, '/speech-models/flex/manifest.json')).status, 500);
  await healthy(hub.port);
});

/** A server whose every answer is `file`, through the hub's one way of sending files. */
async function fileServer(file: string) {
  let last: Promise<void> = Promise.resolve();
  const s = http.createServer((req, res) => { last = sendFile(req, res, file, { headers: { 'content-type': 'application/octet-stream' } }); });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  closers.push(() => { s.closeAllConnections(); s.close(); });
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/`;
  return { url, done: () => last };
}

test('a client that hangs up in the middle of a download ends the read and closes the file', async () => {
  const file = path.join(tmp(), 'big.bin');
  fs.writeFileSync(file, Buffer.alloc(40_000_000));
  const s = await fileServer(file);
  await new Promise<void>((resolve) => {
    const req = http.get(s.url, { agent: false }, (res) => { res.once('data', () => { res.destroy(); }); res.on('error', () => {}); res.on('close', () => resolve()); });
    req.on('error', () => {});
  });
  await Promise.race([s.done(), settle(4000).then(() => { throw new Error('the file was left open'); })]);
});

test('a disk error in the middle of a file cuts that download short and nothing else', async () => {
  const file = path.join(tmp(), 'bad.bin');
  fs.writeFileSync(file, Buffer.alloc(200_000));
  const s = await fileServer(file);
  const open = fsp.open;
  const m = mock.method(fsp, 'open', async (...a: Parameters<typeof open>) => {
    const fh = await open(...a);
    fh.createReadStream = (() => Readable.from((async function* () { yield Buffer.alloc(1000); throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }); })())) as never;
    return fh;
  });
  try {
    const got = await new Promise<{ status: number; complete: boolean }>((resolve) => {
      http.get(s.url, { agent: false }, (res) => { res.resume(); res.on('error', () => {}); res.on('close', () => resolve({ status: res.statusCode ?? 0, complete: res.complete })); });
    });
    assert.deepEqual(got, { status: 200, complete: false }, 'the client sees that the file is not whole');
    await s.done();
  } finally { m.mock.restore(); }
  // the next one is fine
  assert.equal((await new Promise<http.IncomingMessage>((r) => http.get(s.url, { agent: false }, (res) => { res.resume(); r(res); }))).statusCode, 200);
});

test('a shared file whose content is gone or unreadable is not found', async () => {
  const { hub, priya, dir } = await office();
  const auth = { authorization: `Bearer ${priya.session!.fileToken}` };
  const up = await ask(hub.port, '/files?name=iso.pdf', { method: 'POST', headers: { ...auth, 'content-length': '4' }, body: '%PDF' });
  const info = JSON.parse(up.body.toString()) as { id: string };
  assert.equal((await ask(hub.port, `/files/${info.id}`, { headers: auth })).body.toString(), '%PDF');
  const sha = crypto.createHash('sha256').update('%PDF').digest('hex');
  const blob = path.join(dir, 'files', sha.slice(0, 2), sha);
  fs.rmSync(blob);
  fs.mkdirSync(blob);
  for (const o of [{}, { method: 'HEAD' }]) assert.equal((await ask(hub.port, `/files/${info.id}`, { ...o, headers: auth })).status, 404);
  assert.equal((await ask(hub.port, `/files/${info.id}`, { headers: { ...auth, range: 'bytes=0-' } })).status, 404);
  await healthy(hub.port);
});

test('a body an office tool should not send is refused, not fatal', async () => {
  const { hub, owner, priya } = await office();
  const { bot, token } = await owner.request('admin.bots.create', { name: 'Hopper' });
  const space = await owner.request('conv.create', { kind: 'space', name: 'Piping P-12', members: [me(priya)] });
  const post = (p: string, body: string, headers: Record<string, string> = {}) => ask(hub.port, p, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), ...headers }, body });
  const auth = { authorization: `Bearer ${token}` };
  for (const p of ['/api/bot/message', '/api/bot/widget', '/api/bot/notify', '/api/flows', '/api/sessions/priya']) {
    for (const body of ['null', '5', '[]', '{"to":[null],"text":"x","card":5}']) {
      const r = await post(p, body, auth);
      assert.ok(r.status >= 400 && r.status <= 500, `${p} ${body}: ${r.status}`);
    }
  }
  const hook = await owner.request('admin.hooks.create', { botId: bot.id, convId: space.id });
  for (const body of ['payload=null', 'payload=5', '{"attachments":[null],"blocks":[null]}']) {
    const r = await post(hook.path, body, { 'content-type': 'application/x-www-form-urlencoded' });
    assert.ok(r.status >= 400 && r.status <= 500, `${body}: ${r.status}`);
  }
  await healthy(hub.port);
});

test('a discovery packet from port 0 cannot be answered, and does no harm', async () => {
  const a = new HubAnnouncer(() => ({ app: APP_ID }) as never, 0);
  await a.start();
  const sock = (a as unknown as { socket: import('node:dgram').Socket }).socket;
  assert.doesNotThrow(() => sock.emit('message', Buffer.from(JSON.stringify({ app: APP_ID, v: 1, kind: 'probe' })), { address: '127.0.0.1', port: 0, family: 'IPv4', size: 1 }));
  a.stop();
});

test('a frame from the gateway that is not an object, or that a handler fails on, is dropped', () => {
  const warned: string[] = [];
  const gw = Object.create(RemoteGateway.prototype) as { control(ws: unknown, raw: string): void };
  Object.assign(gw, { opts: { log: (_l: string, msg: string) => warned.push(msg), guests: { frame: () => { throw new Error('guest frame'); }, closed: () => { throw new Error('closed'); } } }, streams: new Map() });
  assert.doesNotThrow(() => gw.control({}, 'null'));
  assert.doesNotThrow(() => gw.control({}, '5'));
  assert.doesNotThrow(() => gw.control({}, JSON.stringify({ t: 'g', g: 1, d: '{}' })));
  assert.doesNotThrow(() => gw.control({}, JSON.stringify({ t: 'g-closed', g: 1 })));
  assert.equal(warned.length, 2);
});

test('a language model that cannot be written to disk is a failed download', async () => {
  const dir = tmp();
  const llm = new Llm({ dataDir: dir, model: () => '', log: () => {} });
  const m = (llm as unknown as { pick(): { file: string } }).pick();
  fs.mkdirSync(path.join(dir, 'models', `${m.file}.part`), { recursive: true });
  const f = mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({ async start(c) { for (let i = 0; i < 20; i++) { c.enqueue(new Uint8Array(65_536)); await settle(10); } c.close(); } })));
  try { await assert.rejects(llm.download(), /EISDIR|EPERM|EACCES|illegal operation/); } finally { f.mock.restore(); }
  await settle();
});

/** A connection that says what it was sent and how it ended. */
function dial(port: number, headers: Record<string, string> = {}) {
  const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { rejectUnauthorized: false, headers });
  const got: string[] = [];
  ws.on('message', (m) => got.push(m.toString()));
  ws.on('error', () => {});
  const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
  return { ws, got, closed, open: new Promise<void>((r) => ws.once('open', () => r())) };
}

test('a bad frame on a connection the hub is turning away ends that connection, not the hub', async () => {
  const { hub } = await plainHub();
  const inner = hub as unknown as { gatewaySecret: string; remoteConfig: () => object; outsideAllowed: () => boolean };
  const bad: Array<[string, (ws: WebSocket) => void]> = [
    ['over the size limit', (ws) => ws.send(Buffer.alloc(1_200_000))],
    ['not a WebSocket frame', (ws) => { (ws as unknown as { _socket: { write(b: Buffer): void } })._socket.write(Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff])); }],
  ];
  const cases: Array<[string, Record<string, string>, () => void, string | null]> = [
    ['inside the office', {}, () => {}, null],
    ['outside access off', { 'x-dex-gateway': inner.gatewaySecret }, () => {}, 'turned off'],
    ['not an approved network', { 'x-dex-gateway': inner.gatewaySecret }, () => {
      const was = inner.remoteConfig.bind(hub);
      inner.remoteConfig = () => ({ ...was(), enabled: true });
      inner.outsideAllowed = () => false;
    }, 'approved networks'],
  ];
  for (const [where, headers, arrange, says] of cases) {
    arrange();
    for (const [what, send] of bad) {
      const c = dial(hub.port, headers);
      // before the hub's refusal can close it: the frame is already on its way
      c.ws.once('open', () => send(c.ws));
      await c.open;
      await c.closed;
      if (says) assert.match(c.got.join(), new RegExp(says), `${where}, ${what}`);
      await healthy(hub.port);
    }
  }
});

test('a hub whose port is taken says so instead of ending the process', async () => {
  const { hub } = await plainHub();
  const second = new Hub({ dataDir: tmp(), port: hub.port, host: '127.0.0.1', discoveryPort: false, hubUpdate: false, holidaySeed: false, updates: { firstCheckDelayMs: 10_000_000 } });
  await assert.rejects(second.start(), /EADDRINUSE/);
  await second.stop();
  await settle();
  // and an error the listening server meets later
  (hub as unknown as { server: { emit(e: string, err: Error): boolean } }).server.emit('error', new Error('accept EMFILE'));
  await healthy(hub.port);
});

test('a language model engine that Windows will not start is a failed start', async () => {
  const dir = tmp();
  const bin = path.join(dir, 'llama-server.exe');
  fs.mkdirSync(bin);
  const was = process.env.DEX_LLAMA_SERVER;
  process.env.DEX_LLAMA_SERVER = bin;
  try {
    const llm = new Llm({ dataDir: dir, model: () => '', log: () => {} }) as unknown as { start(): Promise<void>; status(): object };
    const st = llm.status.bind(llm);
    llm.status = () => ({ ...st(), ready: true });
    await assert.rejects(llm.start(), /stopped while starting: .*(ENOENT|EACCES)/);
    await settle();
  } finally { if (was === undefined) delete process.env.DEX_LLAMA_SERVER; else process.env.DEX_LLAMA_SERVER = was; }
});
