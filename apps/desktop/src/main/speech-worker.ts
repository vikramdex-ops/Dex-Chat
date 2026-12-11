// The speech model's own process (an Electron utility process): it loads one model at a time with
// transformers.js on the native ONNX runtime (all CPU cores, off the window's and the main
// process's threads) and turns 16 kHz mono speech into text. Indic Transcribe Flex runs on the
// same runtime through its own loop (speech-flex.ts), from files the office's hub gave this PC. Messages in and out are small JSON
// plus the samples; it never touches the network except to download a model it was asked for.
import path from 'node:path';
import fs from 'node:fs';
import Module from 'node:module';
import os from 'node:os';
import { Flex } from './speech-flex.ts';
import type { OrtLike } from './speech-flex.ts';

type In =
  | { type: 'init'; cacheDir: string; bundledDir: string | null; ortDir?: string }
  | { type: 'load'; id: number; repo: string; dtype: string; download: boolean; engine?: 'flex' | 'nano'; dir?: string }
  | { type: 'run'; id: number; pcm: Float32Array; budget: boolean; language: string; multilingual: boolean; sure?: boolean }
  | { type: 'unload'; id: number };

interface Asr {
  (audio: Float32Array, opts?: Record<string, unknown>): Promise<{ text: string }>;
  dispose?(): Promise<void>;
}

const port = (process as unknown as { parentPort: { on(e: 'message', f: (m: { data: In }) => void): void; postMessage(m: unknown): void } }).parentPort;
let t: typeof import('@huggingface/transformers') | null = null;
let asr: Asr | null = null;
let flex: Flex | null = null;
let loadedRepo = '';

// How sure the model was of a line: the mean log-probability of the words it chose. Measured with
// Moonshine Base on stretches cut by the app's own segmenter: clear speech scores -0.02 to -0.17;
// speech played backwards, far-off speech and two voices at once (sound that is speech-like but
// not words the model knows) score -0.47 to -1.16 and come out as fluent, invented sentences.
// A meeting's record drops a line below this; dictation keeps everything, for the person to edit.
const MIN_SURE = -0.4;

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
      if (loadedRepo === m.repo && (asr || flex)) { port.postMessage({ type: 'loaded', id: m.id }); return; }
      if (asr?.dispose) await asr.dispose().catch(() => {});
      await flex?.dispose();
      asr = null; flex = null; loadedRepo = '';
      if (m.engine) {
        // require, not import(): the bundle is CommonJS, and only require goes through the
        // resolver above that finds the runtime in resources/ort (import() failed in the installed app)
        const ort = Module.createRequire(import.meta.url)('onnxruntime-node') as OrtLike;
        // the cores, not their second threads: more threads than cores made this model slower
        flex = await Flex.load(ort, m.dir ?? '', Math.max(1, Math.min(8, Math.floor(os.availableParallelism() / 2))), m.engine);
        loadedRepo = m.repo;
        port.postMessage({ type: 'loaded', id: m.id });
        return;
      }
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
      await flex?.dispose();
      asr = null; flex = null; loadedRepo = '';
      port.postMessage({ type: 'unloaded', id: m.id });
      return;
    }
    if (m.type === 'run') {
      if (!asr && !flex) throw new Error('No speech model is loaded.');
      const pcm = m.pcm instanceof Float32Array ? m.pcm : new Float32Array(m.pcm as ArrayLike<number>);
      const seconds = pcm.length / 16000;
      if (flex) {
        // no language chosen: the model picks the language for each stretch. The sureness
        // is reported but no line is dropped on it: the bar below was measured for Moonshine.
        const r = await flex.run(pcm, m.language);
        port.postMessage({ type: 'text', id: m.id, text: r.text, sure: r.sure, asked: !!m.sure, dropped: false, seconds });
        return;
      }
      if (!asr) return;
      const opts: Record<string, unknown> = {};
      // a budget for the words: transformers.js otherwise allows Moonshine six tokens per whole second, and cuts the end of a sentence off
      if (m.budget || !/whisper/.test(loadedRepo)) opts.max_new_tokens = Math.ceil(seconds * 8) + 16;
      if (m.multilingual && m.language) opts.language = m.language;
      if (/whisper/.test(loadedRepo) && seconds > 30) opts.chunk_length_s = 30;
      // watch each step: the chosen word is the likeliest one, so its log-probability is -log(sum(exp(logit - max)))
      const x = await lib();
      const steps: number[] = [];
      class Watch extends x.LogitsProcessor {
        _call(_ids: unknown, logits: { data: Float32Array }): unknown {
          const d = logits.data;
          let top = -Infinity;
          for (let i = 0; i < d.length; i++) if (d[i] > top) top = d[i];
          let sum = 0;
          for (let i = 0; i < d.length; i++) sum += Math.exp(d[i] - top);
          // a forced step (a model's language or task token) has one possible word: it says nothing about the speech
          if (sum > 1.000001) steps.push(-Math.log(sum));
          return logits;
        }
      }
      const watch = new x.LogitsProcessorList();
      watch.push(new Watch() as never);
      opts.logits_processor = watch;
      const out = await asr(pcm, opts);
      const sure = steps.length ? steps.reduce((a, b) => a + b, 0) / steps.length : 0;
      const text = String(out?.text ?? '').trim();
      port.postMessage({ type: 'text', id: m.id, text: m.sure && sure < MIN_SURE ? '' : text, sure, asked: !!m.sure, dropped: !!text && !!m.sure && sure < MIN_SURE, seconds });
    }
  } catch (err) {
    port.postMessage({ type: 'error', id: (m as { id?: number }).id ?? 0, message: String((err as Error)?.message ?? err) });
  }
});
