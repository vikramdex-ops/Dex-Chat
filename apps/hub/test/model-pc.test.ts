// The language model on an office PC (model-pc.ts): only an administrator chooses it and only the PC
// they sit at, only that PC is asked and only its answers count, a short absence loses nothing, and
// without it the minutes are the rules'.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiStatus, EngineStatus } from '@dex/core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LLM_MODELS, Llm } from '../src/llm.ts';
import { ModelPc } from '../src/model-pc.ts';
import { me, office } from './office.ts';

const engine = (over: Partial<EngineStatus> = {}): EngineStatus => ({ engine: true, model: 'gemma4-26b-a4b', ready: true, downloading: null, running: false, queued: 0, error: null, dir: 'Q:\\models', moving: null, ...over });
const soon = () => new Promise((r) => setTimeout(r, 50));

test('chosen by an administrator at the PC; asked over its own connection; nobody else can answer', async () => {
  const { hub, owner, priya } = await office();
  await assert.rejects(priya.request('admin.ai.pc', { here: true }), /administrator/i);
  assert.deepEqual(await priya.request('ai.pc.state', { status: engine(), working: [] }), { on: false });

  const asked: Array<{ name: string; data: { id: string; path: string } }> = [], stray: string[] = [];
  owner.on('event', (name: string, data: unknown) => { if (name.startsWith('ai.pc.')) asked.push({ name, data: data as { id: string; path: string } }); });
  priya.on('event', (name: string) => { if (name.startsWith('ai.pc.')) stray.push(name); });
  let s = await owner.request('admin.ai.pc', { here: true }) as AiStatus;
  assert.equal(s.pc?.name, 'vikram-pc');
  assert.equal(s.pc?.online, false, 'not before its app has reported in');
  assert.equal(hub.llm.available(), false);
  assert.equal((await owner.request('ai.pc.state', { status: engine(), working: [] })).on, true);
  s = await owner.request('admin.ai.get', {}) as AiStatus;
  assert.deepEqual([s.pc?.online, s.ready, s.dir], [true, true, 'Q:\\models']);

  const answer = hub.llm.json<{ ok: boolean }>([{ role: 'user', content: 'secret words' }], { type: 'object' });
  await soon();
  const q = asked.find((a) => a.name === 'ai.pc.ask')!.data;
  assert.equal(q.path, '/v1/chat/completions');
  const text = (v: unknown) => JSON.stringify({ choices: [{ message: { content: JSON.stringify(v) } }] });
  await priya.request('ai.pc.answer', { id: q.id, status: 200, text: text({ ok: false }) });
  await owner.request('ai.pc.answer', { id: q.id, status: 200, text: text({ ok: true }) });
  assert.deepEqual(await answer, { ok: true });
  assert.deepEqual(stray, []);

  // the engine there failed (no memory): the hub hears why
  const failed = hub.llm.json([{ role: 'user', content: 'x' }], { type: 'object' });
  const why = assert.rejects(failed, /Not enough free memory/);
  await soon();
  const q2 = asked.filter((a) => a.name === 'ai.pc.ask').at(-1)!.data;
  await owner.request('ai.pc.answer', { id: q2.id, status: 0, text: '', error: 'Not enough free memory for Gemma' });
  await why;

  // folder and download are orders to that PC; back to the hub: it is told, and asked nothing more
  await owner.request('admin.ai.folder', { dir: 'Q:\\elsewhere' });
  await hub.llm.download(); // not admin.ai.download: that also fetches the hub's own search model
  await soon();
  const orders = asked.filter((a) => a.name === 'ai.pc.order').map((a) => a.data as unknown as Record<string, unknown>);
  assert.ok(orders.some((o) => o.folder === 'Q:\\elsewhere') && orders.some((o) => o.download === true));
  s = await owner.request('admin.ai.pc', { here: false }) as AiStatus;
  assert.equal(s.pc, null);
  await soon();
  assert.deepEqual(asked.at(-1), { name: 'ai.pc.order', data: { on: false } });
  assert.ok(me(owner));
});

test('a short absence loses nothing; a restart or a long one ends the question', async () => {
  let up = true;
  const sent: string[] = [];
  const pc = new ModelPc({ chosen: () => ({ deviceId: 'a', name: 'DDS-030' }), inOffice: () => up, model: () => undefined, send: (_d, name) => { sent.push(name); }, changed: () => {}, graceMs: 80 });
  const ids = () => [...(pc as unknown as { waiting: Map<string, unknown> }).waiting.keys()];
  await assert.rejects(pc.post('/tokenize', {}), /not connected/);
  pc.state('a', engine(), []);

  const kept = pc.post('/tokenize', {});
  const [id] = ids();
  up = false; pc.gone('a');
  assert.equal(pc.status().ready, false);
  up = true; pc.state('a', engine(), [id]);
  pc.state('a', engine({ running: true })); // a later report says nothing about questions
  await new Promise((r) => setTimeout(r, 120));
  pc.answer('b', { id, status: 200, text: 'forged' });
  pc.answer('a', { id, status: 200, text: 'mine' });
  assert.equal((await kept).text, 'mine');

  const restarted = assert.rejects(pc.post('/tokenize', {}), /restarted/);
  up = false; pc.gone('a'); up = true; pc.state('a', engine(), []);
  await restarted;

  const lost = assert.rejects(pc.post('/tokenize', {}), /went away/);
  up = false; pc.gone('a');
  await lost;

  up = true; pc.state('a', engine(), []);
  const stop = new AbortController();
  const cut = assert.rejects(pc.post('/tokenize', {}, stop.signal), /too long/);
  stop.abort();
  await cut;
  assert.equal(sent.at(-1), 'ai.pc.cancel');
  pc.stop();
});

test('somebody works on that PC: the model waits for the memory it takes, and gives up after a while or when stopped', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-room-')), m = LLM_MODELS[0], was = process.env.DEX_LLAMA_SERVER;
  process.env.DEX_LLAMA_SERVER = process.execPath; // there, but never reached
  fs.mkdirSync(path.join(root, 'models'));
  for (const f of [m, m.helper!]) for (const n of [f.file, `${f.file}.ok`]) fs.writeFileSync(path.join(root, 'models', n), 'x');
  try {
    const go = (l: Llm) => l.serve('/tokenize', {}, new AbortController().signal);
    await assert.rejects(go(new Llm({ dataDir: root, model: () => m.id, log: () => {}, freeMemory: () => 9.8e9, memoryWaitMs: 30 })), /needs 13\.4 GB and 9\.8 GB is free/);
    const waits = new Llm({ dataDir: root, model: () => m.id, log: () => {}, freeMemory: () => 9.8e9, memoryWaitMs: 200 });
    const stopped = assert.rejects(go(waits), /was stopped/);
    await soon();
    assert.match(waits.status().error ?? '', /Not enough free memory/);
    waits.stop();
    await stopped;
    await assert.rejects(waits.serve('/props', {}, new AbortController().signal), /Not something/);
  } finally {
    if (was === undefined) delete process.env.DEX_LLAMA_SERVER; else process.env.DEX_LLAMA_SERVER = was;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
