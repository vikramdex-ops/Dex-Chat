// The office's language model, on the hub: llama.cpp's llama-server (beside the hub's program,
// like mediasoup-worker) runs a small open-weight model on this machine and answers on the
// loopback address only. The hub asks it for JSON that must match a schema (llama-server turns
// the schema into a grammar, so a reply is always well formed), one job at a time, and stops it
// after a while unused so its memory comes back. The model downloads once (checked against its
// SHA-256) into the hub's data folder. Nothing is ever sent outside this machine.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

export interface LlmModel { id: string; name: string; url: string; file: string; size: number; sha256: string; license: string; ctx: number; params: string }

/** Offered models: open weights under Apache-2.0 or MIT, about 1–3 GB, measured on an office PC's processor. */
export const LLM_MODELS: LlmModel[] = [
  { id: 'qwen3-4b-2507', name: 'Qwen3 4B Instruct 2507', params: '4B', license: 'Apache-2.0', ctx: 16384,
    url: 'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
    file: 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf', size: 2497281120, sha256: '3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597' },
  { id: 'qwen3.5-4b', name: 'Qwen3.5 4B', params: '4B', license: 'Apache-2.0', ctx: 16384,
    url: 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf',
    file: 'Qwen3.5-4B-Q4_K_M.gguf', size: 2740937888, sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4' },
  { id: 'phi4-mini', name: 'Phi-4 mini instruct', params: '3.8B', license: 'MIT', ctx: 16384,
    url: 'https://huggingface.co/unsloth/Phi-4-mini-instruct-GGUF/resolve/main/Phi-4-mini-instruct-Q4_K_M.gguf',
    file: 'Phi-4-mini-instruct-Q4_K_M.gguf', size: 2491874272, sha256: '88c00229914083cd112853aab84ed51b87bdf6b9ce42f532d8c85c7c63b1730a' },
  { id: 'qwen3.5-2b', name: 'Qwen3.5 2B', params: '2B', license: 'Apache-2.0', ctx: 16384,
    url: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf',
    file: 'Qwen3.5-2B-Q4_K_M.gguf', size: 1280835840, sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223' },
];
export const DEFAULT_LLM = 'qwen3-4b-2507';

/** The model that turns text into vectors for searching by meaning (Office memory): small, English, Apache-2.0. */
export const EMBED_MODELS: LlmModel[] = [
  { id: 'nomic-embed-v1.5', name: 'nomic-embed-text v1.5', params: '137M', license: 'Apache-2.0', ctx: 2048,
    url: 'https://huggingface.co/nomic-ai/nomic-embed-text-v1.5-GGUF/resolve/main/nomic-embed-text-v1.5.Q8_0.gguf',
    file: 'nomic-embed-text-v1.5.Q8_0.gguf', size: 146146432, sha256: '3e24342164b3d94991ba9692fdc0dd08e3fd7362e0aacc396a9a5c54a544c3b7' },
];
export const llmModel = (id: string | null | undefined): LlmModel => LLM_MODELS.find((m) => m.id === id) ?? LLM_MODELS.find((m) => m.id === DEFAULT_LLM)!;

export interface LlmStatus {
  /** llama-server is beside the hub (or named by DEX_LLAMA_SERVER). */
  engine: boolean;
  model: string;
  /** The chosen model's file is here and checked. */
  ready: boolean;
  downloading: { received: number; total: number } | null;
  running: boolean;
  queued: number;
  error: string | null;
}

export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }

const IDLE_MS = 10 * 60_000;

/** Where llama-server is: DEX_LLAMA_SERVER, beside the hub's program (llama/), or a development copy. */
export function serverBin(): string | null {
  const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const tries = [
    process.env.DEX_LLAMA_SERVER,
    path.join(path.dirname(process.execPath), 'llama', exe),
    path.join(path.dirname(process.execPath), exe),
  ].filter((p): p is string => !!p);
  return tries.find((p) => fs.existsSync(p)) ?? null;
}

/**
 * POST JSON to llama-server on this machine and read the whole answer. Not `fetch`: Node's fetch
 * gives up when no response headers arrive within five minutes, and one answer for a meeting's
 * minutes takes longer than that on a processor (it then failed as "fetch failed", every time).
 * Here only `signal` ends the wait.
 */
function postJson(port: number, pathname: string, body: unknown, signal?: AbortSignal): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': data.length }, signal }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', (err) => reject(signal?.aborted ? new Error('The language model took too long and was stopped.') : new Error(`The language model engine did not answer: ${err.message}`)));
    req.end(data);
  });
}

const freePort = () => new Promise<number>((res, rej) => {
  const s = net.createServer();
  s.once('error', rej);
  s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
});

export class Llm {
  private readonly dir: string;
  private modelId: () => string;
  private proc: ChildProcess | null = null;
  private port = 0;
  private starting: Promise<void> | null = null;
  private loadedFile = '';
  private idle: ReturnType<typeof setTimeout> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private downloading: LlmStatus['downloading'] = null;
  private error: string | null = null;
  private readonly log: (level: 'info' | 'warn', msg: string, extra?: Record<string, unknown>) => void;
  onStatus?: (s: LlmStatus) => void;

  /** 'embed': the same engine serving an embedding model (vectors, not chat). */
  private readonly kind: 'chat' | 'embed';
  private readonly catalog: LlmModel[];

  constructor(opts: { dataDir: string; model: () => string; log: Llm['log']; kind?: 'chat' | 'embed' }) {
    this.dir = path.join(opts.dataDir, 'models');
    this.modelId = opts.model;
    this.log = opts.log;
    this.kind = opts.kind ?? 'chat';
    this.catalog = this.kind === 'embed' ? EMBED_MODELS : LLM_MODELS;
  }

  private pick(): LlmModel { return this.catalog.find((m) => m.id === this.modelId()) ?? this.catalog[0]; }

  private file(m: LlmModel): string { return path.join(this.dir, m.file); }
  private okFile(m: LlmModel): string { return `${this.file(m)}.ok`; }

  status(): LlmStatus {
    const m = this.pick();
    return { engine: !!serverBin(), model: m.id, ready: fs.existsSync(this.okFile(m)) && fs.existsSync(this.file(m)), downloading: this.downloading, running: !!this.proc, queued: this.queued, error: this.error };
  }

  /** Usable now: the engine is here and the model is downloaded. */
  available(): boolean { const s = this.status(); return s.engine && s.ready; }

  private emit(): void { try { this.onStatus?.(this.status()); } catch { /* listeners only */ } }

  /** Download the chosen model (once), checking its size and SHA-256 as it comes. */
  async download(): Promise<void> {
    const m = this.pick();
    if (this.status().ready || this.downloading) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const part = `${this.file(m)}.part`;
    this.downloading = { received: 0, total: m.size };
    this.error = null;
    this.emit();
    try {
      const res = await fetch(m.url, { redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`The model could not be downloaded (${res.status}).`);
      const hash = crypto.createHash('sha256');
      const out = fs.createWriteStream(part);
      // a disk that is full (or a file that cannot be made) fails the download, not the hub
      let outError: Error | null = null;
      out.on('error', (e) => { outError = e; });
      let got = 0, last = 0;
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        got += chunk.length;
        if (outError) throw outError;
        if (!out.write(chunk)) await once(out, 'drain');
        if (Date.now() - last > 500) { last = Date.now(); this.downloading = { received: got, total: m.size }; this.emit(); }
      }
      await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())));
      const sum = hash.digest('hex');
      if (got !== m.size || sum !== m.sha256) { fs.rmSync(part, { force: true }); throw new Error('The downloaded model did not match its checksum; it was removed.'); }
      fs.renameSync(part, this.file(m));
      fs.writeFileSync(this.okFile(m), sum);
      this.log('info', 'language model downloaded', { model: m.id });
    } catch (err) {
      this.error = (err as Error).message;
      this.log('warn', 'language model download failed', { model: m.id, error: this.error });
      throw err;
    } finally {
      this.downloading = null;
      this.emit();
    }
  }

  /** Remove a model's file (another may be chosen). */
  remove(id: string): void {
    const m = this.catalog.find((x) => x.id === id);
    if (!m) return;
    if (this.loadedFile === this.file(m)) this.stop();
    for (const f of [this.file(m), this.okFile(m), `${this.file(m)}.part`]) fs.rmSync(f, { force: true });
    this.emit();
  }

  private async start(): Promise<void> {
    const m = this.pick();
    const bin = serverBin();
    if (!bin) throw new Error('The language model engine (llama-server) is not installed beside the hub.');
    if (!this.status().ready) throw new Error('The language model is not downloaded yet.');
    if (this.proc && this.loadedFile === this.file(m)) return;
    this.stop();
    this.port = await freePort();
    const threads = Math.max(1, Math.min(8, (await import('node:os')).availableParallelism() - 1));
    const args = ['-m', this.file(m), '--host', '127.0.0.1', '--port', String(this.port), '-c', String(m.ctx), '-t', String(threads), '-np', '1', '--no-webui', '-ngl', '0',
      ...(this.kind === 'embed' ? ['--embedding', '--pooling', 'mean', '-b', '2048', '-ub', '2048'] : ['--jinja'])];
    const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, cwd: path.dirname(bin) });
    this.proc = p;
    this.loadedFile = this.file(m);
    let tail = '';
    p.stderr?.on('data', (b: Buffer) => { tail = (tail + b.toString()).slice(-2000); });
    // Windows would not start it: there is no exit to wait for
    p.on('error', (err) => {
      tail = err.message;
      if (this.proc === p) { this.proc = null; this.loadedFile = ''; }
      this.log('warn', 'llama-server could not be started', { error: err.message });
      this.emit();
    });
    p.on('exit', (code) => {
      if (this.proc === p) { this.proc = null; this.loadedFile = ''; }
      if (code) this.log('warn', 'llama-server stopped', { code, tail: tail.slice(-400) });
      this.emit();
    });
    // ready when /health says so (loading a 2–3 GB model takes a while on a slow disk)
    for (let i = 0; i < 600; i++) {
      if (!this.proc) throw new Error(`The language model engine stopped while starting: ${tail.slice(-200)}`);
      const ok = await fetch(`http://127.0.0.1:${this.port}/health`).then((r) => r.ok, () => false);
      if (ok) { this.emit(); return; }
      await new Promise((r) => setTimeout(r, 500));
    }
    this.stop();
    throw new Error('The language model engine did not start in time.');
  }

  stop(): void {
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    const p = this.proc;
    this.proc = null; this.loadedFile = '';
    if (p && !p.killed) p.kill();
  }

  /** Vectors for texts (an embedding model), one job at a time with the rest. Unit length. */
  embed(texts: string[]): Promise<number[][]> {
    this.queued++;
    const run = this.chain.then(async () => {
      if (this.idle) { clearTimeout(this.idle); this.idle = null; }
      this.starting ??= this.start().finally(() => { this.starting = null; });
      await this.starting;
      const res = await postJson(this.port, '/v1/embeddings', { input: texts });
      if (res.status !== 200) throw new Error(`The embedding model answered ${res.status}: ${res.text.slice(0, 200)}`);
      const body = JSON.parse(res.text) as { data?: Array<{ embedding: number[]; index: number }> };
      return (body.data ?? []).sort((a, b) => a.index - b.index).map((d) => { const n = Math.hypot(...d.embedding) || 1; return d.embedding.map((x) => x / n); });
    });
    this.chain = run.catch(() => {}).finally(() => { this.queued--; this.idle = setTimeout(() => this.stop(), IDLE_MS); this.idle.unref?.(); });
    return run;
  }

  /**
   * One answer as JSON matching `schema` (a JSON Schema). Jobs run one at a time; the engine starts
   * when needed and stops after ten minutes unused.
   */
  json<T>(messages: ChatMessage[], schema: Record<string, unknown>, opts: { maxTokens?: number; timeoutMs?: number } = {}): Promise<T> {
    this.queued++;
    this.emit();
    const run = this.chain.then(async () => {
      if (this.idle) { clearTimeout(this.idle); this.idle = null; }
      this.starting ??= this.start().finally(() => { this.starting = null; });
      await this.starting;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 20 * 60_000);
      try {
        const res = await postJson(this.port, '/v1/chat/completions', {
          messages, temperature: 0, max_tokens: opts.maxTokens ?? 1200,
          response_format: { type: 'json_schema', json_schema: { name: 'answer', schema, strict: true } },
          chat_template_kwargs: { enable_thinking: false },
        }, ctrl.signal);
        if (res.status !== 200) throw new Error(`The language model answered ${res.status}: ${res.text.slice(0, 200)}`);
        const body = JSON.parse(res.text) as { choices?: Array<{ message?: { content?: string } }> };
        const text = body.choices?.[0]?.message?.content ?? '';
        return JSON.parse(text.replace(/^[^{[]*/, '').replace(/[^}\]]*$/, '')) as T;
      } finally {
        clearTimeout(timer);
      }
    });
    this.chain = run.catch(() => {}).finally(() => {
      this.queued--;
      this.idle = setTimeout(() => this.stop(), IDLE_MS);
      this.idle.unref?.();
      this.emit();
    });
    return run;
  }
}
