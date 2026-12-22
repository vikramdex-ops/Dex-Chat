// This PC runs the office's language model for the hub, when an administrator chose it
// (Control room > Policies > Rooms): the hub's questions come over the app's own connection and the
// engine (core/llm.ts, llama-server) answers them here. It starts only with enough free memory (it
// waits up to half an hour for that), on four threads at low priority, and stops after ten minutes
// unused. Nothing listens on the network.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ModelPcOrder, OpName, Ops } from '@dex/core';
import { Llm } from '@dex/core/llm';

export interface ModelPcHost {
  /** The app connected (again): tell the hub what is here and what is still being answered. */
  hello(): Promise<void>;
  /** An event from the hub; true when it was for this. */
  event(name: string, data: unknown): boolean;
  stop(): void;
}

export function modelPcHost(d: {
  request<K extends OpName>(op: K, data: Ops[K]['req']): Promise<Ops[K]['res']>;
  dataDir: string;
  log(level: 'info' | 'warn', msg: string, extra?: Record<string, unknown>): void;
  /** Between tries to hand over an answer while the hub is away. */
  retryMs?: number;
}): ModelPcHost {
  const kept = path.join(d.dataDir, 'model-pc.json');
  const jobs = new Map<string, AbortController>();
  let llm: Llm | null = null;
  let model: string | undefined;
  let stopped = false;

  const folder = (): string | null => { try { return String((JSON.parse(fs.readFileSync(kept, 'utf8')) as { dir?: string }).dir ?? '') || null; } catch { return null; } };
  const report = () => { if (llm) void d.request('ai.pc.state', { status: llm.status() }).catch(() => { /* not connected: hello() tells it */ }); };

  async function moveTo(to: string): Promise<void> {
    if (!path.isAbsolute(to) || /^\\\\/.test(to)) throw new Error('Give the full path of a folder on this PC\'s own drives.');
    fs.mkdirSync(to, { recursive: true });
    await llm!.moveTo(to);
    fs.writeFileSync(kept, JSON.stringify({ dir: to }));
  }

  function apply(o: ModelPcOrder): void {
    if (!o.on) {
      for (const c of jobs.values()) c.abort();
      if (llm) { llm.stop(); llm = null; d.log('info', 'this PC no longer runs the office model'); }
      return;
    }
    model = o.model;
    if (!llm) {
      llm = new Llm({ dataDir: d.dataDir, modelsDir: folder(), model: () => model, freeMemory: os.freemem, log: d.log });
      llm.onStatus = report;
      d.log('info', 'this PC runs the office model', { model: model ?? '' });
    }
    if (o.folder) void moveTo(o.folder).catch((err: Error) => d.log('warn', 'models folder not changed', { error: err.message })).finally(report);
    if (o.download) void llm.download().catch(() => { /* its status says why */ });
    report();
  }

  async function hello(): Promise<void> {
    // an older hub does not know this
    const o = await d.request('ai.pc.state', { status: llm?.status() ?? null, working: [...jobs.keys()] }).catch(() => null);
    if (o && !stopped) apply(o);
  }

  async function ask(q: { id: string; path: string; body: unknown }): Promise<void> {
    const c = new AbortController();
    jobs.set(q.id, c);
    let a: Ops['ai.pc.answer']['req'];
    try {
      if (!llm) throw new Error('This PC does not run the office model.');
      a = { id: q.id, ...(await llm.serve(q.path, q.body, c.signal)) };
    } catch (err) { a = { id: q.id, status: 0, text: '', error: (err as Error).message.slice(0, 300) }; }
    // the hub may be away for a moment (its own update): the answer took minutes, so it is kept and offered again
    for (let i = 0; i < 60 && !stopped && !c.signal.aborted; i++) {
      if (await d.request('ai.pc.answer', a).then(() => true, () => false)) break;
      await new Promise((r) => setTimeout(r, d.retryMs ?? 2000));
    }
    jobs.delete(q.id);
  }

  return {
    hello,
    event(name, data) {
      if (name === 'ai.pc.order') { const o = data as ModelPcOrder; apply(o); if (o.on) void hello(); return true; }
      if (name === 'ai.pc.ask') { void ask(data as { id: string; path: string; body: unknown }); return true; }
      if (name === 'ai.pc.cancel') { jobs.get((data as { id: string }).id)?.abort(); return true; }
      return false;
    },
    stop() { stopped = true; for (const c of jobs.values()) c.abort(); llm?.stop(); },
  };
}
