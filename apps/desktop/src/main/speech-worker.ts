// The speech model's own process (an Electron utility process): it loads one model at a time with
// transformers.js on the native ONNX runtime (all CPU cores, off the window's and the main
// process's threads) and turns 16 kHz mono speech into text. Messages in and out are small JSON
// plus the samples; it never touches the network except to download a model it was asked for.
import path from 'node:path';
import fs from 'node:fs';
import Module from 'node:module';

type In =
  | { type: 'init'; cacheDir: string; bundledDir: string | null; ortDir?: string }
  | { type: 'load'; id: number; repo: string; dtype: string; download: boolean }
  | { type: 'run'; id: number; pcm: Float32Array; budget: boolean; language: string; multilingual: boolean }
  | { type: 'unload'; id: number };

interface Asr {
  (audio: Float32Array, opts?: Record<string, unknown>): Promise<{ text: string }>;
  dispose?(): Promise<void>;
}

const port = (process as unknown as { parentPort: { on(e: 'message', f: (m: { data: In }) => void): void; postMessage(m: unknown): void } }).parentPort;
let t: typeof import('@huggingface/transformers') | null = null;
let asr: Asr | null = null;
let loadedRepo = '';

async function lib(): Promise<typeof import('@huggingface/transformers')> {
  t ??= await import('@huggingface/transformers');
  return t;
}

port.on('message', async ({ data: m }) => {
  try {
    if (m.type === 'init') {
      // The native ONNX runtime is not inside the app's archive: it is in resources/ort. A utility
      // process started from the archive does not search NODE_PATH, so the name is resolved here
      // (without this the installed app wrote nothing down, and only the installed app).
      if (m.ortDir) {
        const M = Module as unknown as { _resolveFilename(request: string, ...rest: unknown[]): string };
        const resolve = M._resolveFilename;
        const dir = m.ortDir;
        M._resolveFilename = function (request: string, ...rest: unknown[]): string {
          try { return resolve.call(this, request, ...rest); } catch (err) {
            if (request !== 'onnxruntime-node' && !request.startsWith('onnxruntime-node/')) throw err;
            return resolve.call(this, path.join(dir, request), ...rest);
          }
        };
      }
      const x = await lib();
      fs.mkdirSync(m.cacheDir, { recursive: true });
      x.env.cacheDir = m.cacheDir;
      x.env.allowLocalModels = !!m.bundledDir;
      if (m.bundledDir) x.env.localModelPath = m.bundledDir.endsWith(path.sep) ? m.bundledDir : m.bundledDir + path.sep;
      x.env.allowRemoteModels = true;
      port.postMessage({ type: 'inited' });
      return;
    }
    if (m.type === 'load') {
      const x = await lib();
      if (loadedRepo === m.repo && asr) { port.postMessage({ type: 'loaded', id: m.id }); return; }
      if (asr?.dispose) await asr.dispose().catch(() => {});
      asr = null; loadedRepo = '';
      const files = new Map<string, { loaded: number; total: number }>();
      let last = 0;
      const pipe = await x.pipeline('automatic-speech-recognition', m.repo, {
        dtype: m.dtype as 'q8', device: 'cpu',
        progress_callback: (p: { status: string; file?: string; loaded?: number; total?: number }) => {
          if (p.status !== 'progress' || !p.file) return;
          files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
          const now = Date.now();
          if (now - last < 250) return;
          last = now;
          let received = 0, total = 0;
          for (const f of files.values()) { received += f.loaded; total += f.total; }
          port.postMessage({ type: 'progress', id: m.id, received, total });
        },
      });
      asr = pipe as unknown as Asr;
      loadedRepo = m.repo;
      port.postMessage({ type: 'loaded', id: m.id });
      return;
    }
    if (m.type === 'unload') {
      if (asr?.dispose) await asr.dispose().catch(() => {});
      asr = null; loadedRepo = '';
      port.postMessage({ type: 'unloaded', id: m.id });
      return;
    }
    if (m.type === 'run') {
      if (!asr) throw new Error('No speech model is loaded.');
      const pcm = m.pcm instanceof Float32Array ? m.pcm : new Float32Array(m.pcm as ArrayLike<number>);
      const seconds = pcm.length / 16000;
      const opts: Record<string, unknown> = {};
      // a budget for the words: transformers.js otherwise allows Moonshine six tokens per whole second, and cuts the end of a sentence off
      if (m.budget || !/whisper/.test(loadedRepo)) opts.max_new_tokens = Math.ceil(seconds * 8) + 16;
      if (m.multilingual && m.language) opts.language = m.language;
      if (/whisper/.test(loadedRepo) && seconds > 30) opts.chunk_length_s = 30;
      const out = await asr(pcm, opts);
      port.postMessage({ type: 'text', id: m.id, text: String(out?.text ?? '').trim() });
    }
  } catch (err) {
    port.postMessage({ type: 'error', id: (m as { id?: number }).id ?? 0, message: String((err as Error)?.message ?? err) });
  }
});
