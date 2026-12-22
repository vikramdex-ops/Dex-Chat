// The office's language model, on the hub: llama.cpp's llama-server (beside the hub's program,
// like mediasoup-worker) runs a small open-weight model on this machine and answers on the
// loopback address only. The hub asks it for JSON that must match a schema (llama-server turns
// the schema into a grammar, so a reply is always well formed), one job at a time, and stops it
// after a while unused so its memory comes back. The model downloads once (checked against its
// SHA-256) into the hub's data folder. Nothing is ever sent outside this machine, unless an
// administrator chose an office PC to run the models: then the hub's `remote` carries the questions
// there, and the app on that PC answers them with this same class (`serve`).
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

/** A file the engine needs: where it comes from, its size and SHA-256. */
export interface LlmFile { url: string; file: string; size: number; sha256: string }

export interface LlmModel extends LlmFile {
  id: string; name: string; license: string; ctx: number; params: string;
  /** A small draft head that guesses the next words for the model to check (speculative decoding): faster, same answer. */
  helper?: LlmFile;
  /** Memory it takes at its peak, in bytes: checked before it starts on somebody's PC. */
  memory?: number;
  /** Processor threads (default: all but one, at most 4 for minutes, 8 for searching). */
  threads?: number;
  /** More llama-server flags for this model; the helper's path follows `-md`. */
  flags?: string[];
}

/** Offered models: open weights under Apache-2.0 or MIT, measured on an office PC's processor (docs/MEETINGS.md, "Measured"). */
export const LLM_MODELS: LlmModel[] = [
  // the benchmark's winner (11 Dec 2026): a mixture of experts, 26B weights with 4B used per word, at
  // 2.7 bits; its MTP head drafts words the model then checks. Four threads at low priority, flash
  // attention, no memory lock: the hub's other work keeps the rest of the processor.
  { id: 'gemma4-26b-a4b', name: 'Gemma 4 26B-A4B', params: '26B (4B active)', license: 'Apache-2.0', ctx: 65536, memory: 13.4e9,
    url: 'https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF/resolve/main/gemma-4-26B-A4B-it-UD-IQ2_M.gguf',
    file: 'gemma-4-26B-A4B-it-UD-IQ2_M.gguf', size: 10014755296, sha256: '3fe245f4436ab44c103291222e81c514e53ca382871b555df24fea11e36b3c3a',
    helper: { url: 'https://huggingface.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF/resolve/main/MTP/mtp-gemma-4-26B-A4B-it-Q4_0.gguf',
      file: 'mtp-gemma-4-26B-A4B-it-Q4_0.gguf', size: 251939328, sha256: '7272d97595f0d4c74bd7b623492b7dbdaafd8b7c72f329a8270ba4eca68f768a' },
    flags: ['-fa', 'on', '-lm', 'none', '--spec-type', 'draft-mtp'] },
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
export const DEFAULT_LLM = 'gemma4-26b-a4b';
/** The default before Gemma: a hub that has it, and where nobody chose a model, goes on with it (see `pick`). */
const FORMER_DEFAULT_LLM = 'qwen3-4b-2507';

/**
 * For every minutes model. The hub's PC is also somebody's work PC, and the model runs during meetings
 * too, reading along: four threads at low priority; no copies of old prompts kept and few checkpoints
 * (the defaults keep up to 8 GB of them: Gemma took 18.7 GB at 52k tokens, 14.5 with these).
 */
const MINUTES_THREADS = 4;
const MINUTES_FLAGS = ['--prio', '-1', '--poll', '0', '--cache-ram', '0', '--ctx-checkpoints', '8'];

/** llama-server's options for a model: `file` finds one of its files, `cores` is what this PC has. */
export function engineArgs(m: LlmModel, kind: 'chat' | 'embed', port: number, cores: number, file: (f: LlmFile) => string): string[] {
  const threads = m.threads ?? Math.max(1, Math.min(kind === 'embed' ? 8 : MINUTES_THREADS, cores - 1));
  return ['-m', file(m), '--host', '127.0.0.1', '--port', String(port), '-c', String(m.ctx), '-t', String(threads), '-np', '1', '--no-webui', '-ngl', '0',
    ...(kind === 'embed' ? ['--embedding', '--pooling', 'mean', '-b', '2048', '-ub', '2048'] : ['--jinja', ...MINUTES_FLAGS]),
    ...(m.flags ?? []), ...(m.helper ? ['-md', file(m.helper)] : [])];
}

/** Everything a model needs on disk: the model, then its helper. */
export const modelFiles = (m: LlmModel): LlmFile[] => (m.helper ? [m, m.helper] : [m]);
/** Bytes to download for a model, its helper included. */
export const modelBytes = (m: LlmModel): number => modelFiles(m).reduce((a, f) => a + f.size, 0);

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
  /** The folder the models are kept in. */
  dir: string;
  /** Moving the models to another folder (bytes). */
  moving: { received: number; total: number } | null;
}

export interface ChatMessage { role: 'system' | 'user' | 'assistant'; content: string }

const IDLE_MS = 10 * 60_000;
/** All the hub asks of the engine on another PC. */
const SERVED = ['/v1/chat/completions', '/tokenize'];

/** The engine on another office PC, as the hub sees it (apps/hub/src/model-pc.ts). */
export interface RemoteEngine {
  status(): LlmStatus;
  post(pathname: string, body: unknown, signal?: AbortSignal): Promise<{ status: number; text: string }>;
  download(): void;
}

/** Where llama-server is: DEX_LLAMA_SERVER, beside the hub's program (llama/), or a development copy. */
export function serverBin(): string | null {
  const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const tries = [
    process.env.DEX_LLAMA_SERVER,
    path.join(path.dirname(process.execPath), 'llama', exe),
    path.join(path.dirname(process.execPath), exe),
    // in the desktop app (Electron): with its resources
    path.join((process as { resourcesPath?: string }).resourcesPath ?? '', 'llama', exe),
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
  private dir: string;
  private modelId: () => string | undefined;
  private proc: ChildProcess | null = null;
  private port = 0;
  private starting: Promise<void> | null = null;
  private loadedFile = '';
  private idle: ReturnType<typeof setTimeout> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private downloading: LlmStatus['downloading'] = null;
  private moving: LlmStatus['moving'] = null;
  private error: string | null = null;
  private readonly log: (level: 'info' | 'warn', msg: string, extra?: Record<string, unknown>) => void;
  onStatus?: (s: LlmStatus) => void;

  /** The office PC that runs the models instead of this machine, when one was chosen. */
  private readonly remote: () => RemoteEngine | null;
  /** Free memory on somebody's work PC: the model starts only when it fits, and waits a while for that. */
  private readonly freeMemory: (() => number) | null;
  private readonly memoryWaitMs: number;
  /** Counts stops: a start still waiting for memory gives up. */
  private stops = 0;
  /** 'embed': the same engine serving an embedding model (vectors, not chat). */
  private readonly kind: 'chat' | 'embed';
  private readonly catalog: LlmModel[];

  /** `modelsDir`: where the models are kept (default: the hub's data folder, models). */
  constructor(opts: { dataDir: string; modelsDir?: string | null; model: () => string | undefined; log: Llm['log']; kind?: 'chat' | 'embed'; remote?: () => RemoteEngine | null; freeMemory?: () => number; memoryWaitMs?: number }) {
    this.dir = opts.modelsDir || path.join(opts.dataDir, 'models');
    this.modelId = opts.model;
    this.log = opts.log;
    this.kind = opts.kind ?? 'chat';
    this.remote = opts.remote ?? (() => null);
    this.freeMemory = opts.freeMemory ?? null;
    this.memoryWaitMs = opts.memoryWaitMs ?? 30 * 60_000;
    this.catalog = this.kind === 'embed' ? EMBED_MODELS : LLM_MODELS;
  }

  /**
   * The model an administrator chose. Nobody chose: the default, unless this hub has only the former
   * default. An update must not stop the office's minutes until 10 GB is downloaded, nor take the
   * memory Gemma needs, before somebody decides so.
   */
  private pick(): LlmModel {
    const chosen = this.modelId(), first = this.catalog[0];
    if (chosen) return this.catalog.find((m) => m.id === chosen) ?? first;
    const former = this.catalog.find((m) => m.id === FORMER_DEFAULT_LLM);
    const here = (m: LlmModel) => modelFiles(m).every((f) => this.has(f));
    return former && here(former) && !here(first) ? former : first;
  }

  private file(f: LlmFile): string { return path.join(this.dir, f.file); }
  private okFile(f: LlmFile): string { return `${this.file(f)}.ok`; }
  private has(f: LlmFile): boolean { return fs.existsSync(this.okFile(f)) && fs.existsSync(this.file(f)); }

  status(): LlmStatus {
    const r = this.remote();
    if (r) return { ...r.status(), queued: this.queued };
    const m = this.pick();
    return { engine: !!serverBin(), model: m.id, ready: !this.moving && modelFiles(m).every((f) => this.has(f)), downloading: this.downloading, running: !!this.proc, queued: this.queued, error: this.error, dir: this.dir, moving: this.moving };
  }

  /** Usable now: the engine is here and the model is downloaded. */
  available(): boolean { const s = this.status(); return s.engine && s.ready; }

  private emit(): void { try { this.onStatus?.(this.status()); } catch { /* listeners only */ } }

  /** Download the chosen model and its helper (once), checking each one's size and SHA-256 as it comes. */
  async download(): Promise<void> {
    const r = this.remote();
    if (r) { r.download(); return; }
    const m = this.pick();
    if (this.status().ready || this.downloading || this.moving) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const files = modelFiles(m).filter((f) => !this.has(f));
    const total = files.reduce((a, f) => a + f.size, 0);
    let before = 0;
    this.downloading = { received: 0, total };
    this.error = null;
    this.emit();
    try {
      for (const f of files) {
        await this.fetchChecked(f, (got) => { this.downloading = { received: before + got, total }; this.emit(); });
        before += f.size;
      }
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

  /**
   * One file, checked against its size and SHA-256. A download cut off part way (a 10 GB model over
   * an office line) carries on from where it stopped: what came is hashed again, the rest is asked for.
   */
  private async fetchChecked(f: LlmFile, progress: (got: number) => void): Promise<void> {
    // the file is there already (copied into the folder): checked, not fetched again
    if (fs.existsSync(this.file(f)) && fs.statSync(this.file(f)).size === f.size) {
      const h = crypto.createHash('sha256');
      let n = 0, last = 0;
      for await (const c of fs.createReadStream(this.file(f))) { h.update(c as Buffer); n += (c as Buffer).length; if (Date.now() - last > 500) { last = Date.now(); progress(n); } }
      if (h.digest('hex') === f.sha256) { fs.writeFileSync(this.okFile(f), f.sha256); return; }
    }
    const part = `${this.file(f)}.part`;
    let hash = crypto.createHash('sha256');
    let got = 0;
    if (fs.existsSync(part)) {
      if (fs.statSync(part).size < f.size) { for await (const c of fs.createReadStream(part)) { hash.update(c as Buffer); got += (c as Buffer).length; } } else fs.rmSync(part, { force: true });
    }
    const res = await fetch(f.url, { redirect: 'follow', headers: got ? { range: `bytes=${got}-` } : {} });
    // the server would not carry on: from the start
    if (got && res.status !== 206) { got = 0; hash = crypto.createHash('sha256'); fs.rmSync(part, { force: true }); }
    if (!res.ok || !res.body) throw new Error(`The model could not be downloaded (${res.status}).`);
    await this.write(f, part, res, hash, got, progress);
  }

  private async write(f: LlmFile, part: string, res: Response, hash: crypto.Hash, got: number, progress: (got: number) => void): Promise<void> {
    const out = fs.createWriteStream(part, { flags: got ? 'a' : 'w' });
    // a disk that is full (or a file that cannot be made) fails the download, not the hub
    let outError: Error | null = null;
    out.on('error', (e) => { outError = e; });
    let last = 0;
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        hash.update(chunk);
        got += chunk.length;
        if (outError) throw outError;
        if (!out.write(chunk)) await once(out, 'drain');
        if (Date.now() - last > 500) { last = Date.now(); progress(got); }
      }
    } finally {
      await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(outError ?? e) : r())));
    }
    const sum = hash.digest('hex');
    if (got !== f.size || sum !== f.sha256) { fs.rmSync(part, { force: true }); throw new Error('The downloaded model did not match its checksum; it was removed.'); }
    fs.renameSync(part, this.file(f));
    fs.writeFileSync(this.okFile(f), sum);
  }

  /** Remove a model's files (another may be chosen). A helper another offered model still uses stays. */
  remove(id: string): void {
    const m = this.catalog.find((x) => x.id === id);
    if (!m) return;
    if (this.loadedFile === this.file(m)) this.stop();
    const shared = new Set(this.catalog.filter((x) => x !== m).flatMap((x) => modelFiles(x).map((f) => f.file)));
    for (const f of modelFiles(m).filter((x) => !shared.has(x.file))) for (const p of [this.file(f), this.okFile(f), `${this.file(f)}.part`]) fs.rmSync(p, { force: true });
    this.emit();
  }

  /**
   * Keep the models in another folder (the hub PC's C: is small): waits for the job in hand, stops
   * the engine, and moves this engine's files there (across drives: all copied, then the old ones
   * removed). Jobs asked for meanwhile wait for it. When a file cannot be moved, nothing is: the
   * models stay where they were, and it throws.
   */
  moveTo(dir: string): Promise<void> {
    const to = path.resolve(dir);
    if (path.relative(this.dir, to) === '') return Promise.resolve();
    if (this.downloading) return Promise.reject(new Error('A model is downloading; move the folder when it is done.'));
    this.queued++;
    const run = this.chain.then(async () => {
      this.stop();
      fs.mkdirSync(to, { recursive: true });
      const names = this.catalog.flatMap((m) => modelFiles(m)).flatMap((f) => [f.file, `${f.file}.ok`, `${f.file}.part`]);
      const files = [...new Set(names)].filter((n) => fs.existsSync(path.join(this.dir, n)));
      const total = files.reduce((a, n) => a + fs.statSync(path.join(this.dir, n)).size, 0);
      const free = (() => { try { const st = fs.statfsSync(to); return st.bavail * st.bsize; } catch { return Infinity; } })();
      const sameDrive = path.parse(to).root.toLowerCase() === path.parse(this.dir).root.toLowerCase();
      if (!sameDrive && total > free) {
        this.error = `The models were not moved: that drive has ${(free / 1e9).toFixed(1)} GB free and they need ${(total / 1e9).toFixed(1)} GB.`;
        this.emit();
        throw new Error(this.error);
      }
      this.moving = { received: 0, total };
      this.error = null;
      this.emit();
      const from = (n: string) => path.join(this.dir, n), dest = (n: string) => path.join(to, n);
      const renamed: string[] = [];
      try {
        if (sameDrive) {
          for (const n of files) { fs.renameSync(from(n), dest(n)); renamed.push(n); }
        } else {
          // another drive: every file is copied first, and the old ones go only once all are there
          let done = 0;
          for (const n of files) {
            let got = 0, last = 0;
            const src = fs.createReadStream(from(n));
            src.on('data', (c) => { got += c.length; if (Date.now() - last > 500) { last = Date.now(); this.moving = { received: done + got, total }; this.emit(); } });
            await pipeline(src, fs.createWriteStream(`${dest(n)}.moving`));
            done += got;
          }
          for (const n of files) fs.renameSync(`${dest(n)}.moving`, dest(n));
          for (const n of files) fs.rmSync(from(n), { force: true });
        }
        this.log('info', 'language models moved', { from: this.dir, to, files: files.length });
        this.dir = to;
      } catch (err) {
        // nothing half moved: the files stay in the old folder
        for (const n of renamed) { try { fs.renameSync(dest(n), from(n)); } catch { /* left where it is */ } }
        for (const n of files) fs.rmSync(`${dest(n)}.moving`, { force: true });
        this.error = `The models could not be moved: ${(err as Error).message}`;
        throw new Error(this.error);
      } finally {
        this.moving = null;
        this.emit();
      }
    });
    this.chain = run.catch(() => {}).finally(() => { this.queued--; this.emit(); });
    return run;
  }

  private async start(): Promise<void> {
    if (this.remote()) return;
    const m = this.pick();
    const bin = serverBin();
    if (!bin) throw new Error('The language model engine (llama-server) is not installed beside the hub.');
    if (!this.status().ready) throw new Error('The language model is not downloaded yet.');
    if (this.proc && this.loadedFile === this.file(m)) return;
    this.stop();
    await this.room(m);
    this.port = await freePort();
    const args = engineArgs(m, this.kind, this.port, os.availableParallelism(), (f) => this.file(f));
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
    // ready when /health says so (loading a 10 GB model takes a while on a slow disk)
    for (let i = 0; i < 600; i++) {
      if (!this.proc) throw new Error(`The language model engine stopped while starting: ${tail.slice(-200)}`);
      const ok = await fetch(`http://127.0.0.1:${this.port}/health`).then((r) => r.ok, () => false);
      if (ok) { this.emit(); return; }
      await new Promise((r) => setTimeout(r, 500));
    }
    this.stop();
    throw new Error('The language model engine did not start in time.');
  }

  /** Waits until the model fits in the free memory: a heavy job on this PC may be over in a few minutes. */
  private async room(m: LlmModel): Promise<void> {
    if (!this.freeMemory || !m.memory) return;
    const until = Date.now() + this.memoryWaitMs, stops = this.stops;
    let short = '';
    while (this.freeMemory() < m.memory) {
      short = `Not enough free memory for ${m.name}: it needs ${(m.memory / 1e9).toFixed(1)} GB and ${(this.freeMemory() / 1e9).toFixed(1)} GB is free.`;
      if (Date.now() >= until) throw new Error(short);
      if (this.error !== short) { this.error = short; this.emit(); }
      await new Promise((r) => setTimeout(r, Math.min(15_000, Math.max(1, until - Date.now()))));
      if (this.stops !== stops) throw new Error('The language model was stopped.');
    }
    if (short) { this.error = null; this.emit(); }
  }

  stop(): void {
    this.stops++;
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    const p = this.proc;
    this.proc = null; this.loadedFile = '';
    if (p && !p.killed) p.kill();
  }

  /** A question to the engine: here, or on the office PC that runs it. */
  private post(pathname: string, body: unknown, signal?: AbortSignal): Promise<{ status: number; text: string }> {
    const r = this.remote();
    return r ? r.post(pathname, body, signal) : postJson(this.port, pathname, body, signal);
  }

  /** The hub's question, answered on this PC (the model PC): the engine starts if it must, one question at a time. */
  serve(pathname: string, body: unknown, signal: AbortSignal): Promise<{ status: number; text: string }> {
    if (!SERVED.includes(pathname)) return Promise.reject(new Error('Not something the engine is asked.'));
    return this.job(() => { signal.throwIfAborted(); return postJson(this.port, pathname, body, signal); });
  }

  /** Vectors for texts (an embedding model), one job at a time with the rest. Unit length. */
  embed(texts: string[]): Promise<number[][]> {
    this.queued++;
    const run = this.chain.then(async () => {
      if (this.idle) { clearTimeout(this.idle); this.idle = null; }
      this.starting ??= this.start().finally(() => { this.starting = null; });
      await this.starting;
      const res = await this.post('/v1/embeddings', { input: texts });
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
    return this.answer<T>(messages, schema, opts).then((r) => r.value);
  }

  /** The same, with the answer's text as the model wrote it (to hand back to it word for word, so its cache still matches). */
  answer<T>(messages: ChatMessage[], schema: Record<string, unknown>, opts: { maxTokens?: number; timeoutMs?: number } = {}): Promise<{ value: T; text: string }> {
    return this.job(async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 20 * 60_000);
      try {
        const res = await this.post('/v1/chat/completions', {
          messages, temperature: 0, max_tokens: opts.maxTokens ?? 1200,
          response_format: { type: 'json_schema', json_schema: { name: 'answer', schema, strict: true } },
          chat_template_kwargs: { enable_thinking: false },
        }, ctrl.signal);
        if (res.status !== 200) throw new Error(`The language model answered ${res.status}: ${res.text.slice(0, 200)}`);
        const body = JSON.parse(res.text) as { choices?: Array<{ message?: { content?: string } }> };
        const text = body.choices?.[0]?.message?.content ?? '';
        return { value: JSON.parse(text.replace(/^[^{[]*/, '').replace(/[^}\]]*$/, '')) as T, text };
      } finally {
        clearTimeout(timer);
      }
    });
  }

  /**
   * Read `messages` into the engine's cache without answering (one token), so a later question that
   * starts with them reads only what was added (listening along to a meeting). Waits its turn like
   * any job; skipped (false) when the model is not ready.
   */
  prefill(messages: ChatMessage[], timeoutMs = 10 * 60_000): Promise<boolean> {
    if (!this.available()) return Promise.resolve(false);
    return this.job(async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await this.post('/v1/chat/completions', { messages, temperature: 0, max_tokens: 1, chat_template_kwargs: { enable_thinking: false } }, ctrl.signal);
        if (res.status !== 200) throw new Error(`The language model answered ${res.status}: ${res.text.slice(0, 200)}`);
        return true;
      } finally {
        clearTimeout(timer);
      }
    });
  }

  /** Tokens in a text by the loaded model's own tokenizer (starts the engine). */
  tokens(text: string): Promise<number> {
    return this.job(async () => {
      const res = await this.post('/tokenize', { content: text });
      if (res.status !== 200) throw new Error(`The language model answered ${res.status}: ${res.text.slice(0, 200)}`);
      return ((JSON.parse(res.text) as { tokens?: unknown[] }).tokens ?? []).length;
    });
  }

  /** One job after the others: the engine started, and stopped after ten minutes unused. */
  private job<T>(work: () => Promise<T>): Promise<T> {
    this.queued++;
    this.emit();
    const run = this.chain.then(async () => {
      if (this.idle) { clearTimeout(this.idle); this.idle = null; }
      this.starting ??= this.start().finally(() => { this.starting = null; });
      await this.starting;
      return work();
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
