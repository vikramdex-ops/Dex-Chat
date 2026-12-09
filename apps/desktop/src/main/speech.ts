// Speech to text on this PC: the chosen model, its download, and the process that runs it
// (speech-worker.ts). The window sends stretches of speech (16 kHz mono) and gets text back; one
// stretch is written at a time, in the order they came. The choice and the person's own words are
// kept in speech.json in the app's data folder; models download into speech-models beside it.
import path from 'node:path';
import fs from 'node:fs';
import { app, BrowserWindow, ipcMain, utilityProcess } from 'electron';
import type { UtilityProcess } from 'electron';
import { DEFAULT_SPEECH_MODEL, SPEECH_MODELS, speechModel } from '../shared/speech-models.ts';
import type { SpeechState } from '../shared/speech-models.ts';
import { appLog } from './applog.ts';

interface Saved { model: string; installed: string[]; vocabulary: string[]; language: string }

const dataFile = () => path.join(app.getPath('userData'), 'speech.json');
const cacheDir = () => path.join(app.getPath('userData'), 'speech-models');
/** The model that ships with the app (packaged: resources/speech-models; development: the build's copy). */
function bundledDir(): string | null {
  const dirs = app.isPackaged ? [path.join(process.resourcesPath, 'speech-models')] : [path.join(app.getAppPath(), 'build', 'speech-models')];
  return dirs.find((d) => fs.existsSync(d)) ?? null;
}
/** The native ONNX runtime the worker loads (packaged: resources/ort/node_modules). */
function nodePath(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'ort', 'node_modules') : path.resolve(app.getAppPath(), '..', '..', 'node_modules');
}

function load(): Saved {
  try {
    const s = JSON.parse(fs.readFileSync(dataFile(), 'utf-8')) as Partial<Saved>;
    return {
      model: SPEECH_MODELS.some((m) => m.id === s.model) ? s.model! : DEFAULT_SPEECH_MODEL,
      installed: Array.isArray(s.installed) ? s.installed.filter((id) => SPEECH_MODELS.some((m) => m.id === id)) : [],
      vocabulary: Array.isArray(s.vocabulary) ? s.vocabulary.map(String).slice(0, 500) : [],
      language: typeof s.language === 'string' ? s.language.slice(0, 8) : '',
    };
  } catch { return { model: DEFAULT_SPEECH_MODEL, installed: [], vocabulary: [], language: '' }; }
}

export class Speech {
  private saved = load();
  private proc: UtilityProcess | null = null;
  private seq = 0;
  private readonly waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void; progress?: (r: number, t: number) => void }>();
  private chain: Promise<unknown> = Promise.resolve();
  private loaded = '';
  private loading: Promise<void> | null = null;
  private downloading: SpeechState['downloading'] = null;
  private error: string | null = null;

  state(): SpeechState {
    const installed = SPEECH_MODELS.filter((m) => (m.bundled && bundledDir()) || this.saved.installed.includes(m.id)).map((m) => m.id);
    return { model: this.saved.model, installed, downloading: this.downloading, ready: this.loaded === this.saved.model, loading: !!this.loading && !this.downloading, error: this.error, vocabulary: this.saved.vocabulary, language: this.saved.language };
  }

  private save(): void {
    try { fs.writeFileSync(dataFile(), JSON.stringify(this.saved, null, 1)); } catch (err) { appLog.warn('main', 'speech settings not saved', { error: (err as Error).message }); }
  }

  private emit(): void {
    const s = this.state();
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('speech:state', s);
  }

  private worker(): UtilityProcess {
    if (this.proc) return this.proc;
    const p = utilityProcess.fork(path.join(__dirname, 'speech-worker.cjs'), [], {
      serviceName: 'Dexterity Connect speech', stdio: 'pipe',
      env: { ...process.env, NODE_PATH: nodePath(), ORT_DISABLE_TELEMETRY: '1' },
    });
    p.stderr?.on('data', (b: Buffer) => appLog.info('main', 'speech worker', { out: String(b).slice(0, 400) }));
    p.on('message', (m: { type: string; id?: number; text?: string; message?: string; received?: number; total?: number; sure?: number; asked?: boolean; dropped?: boolean; seconds?: number }) => {
      const w = m.id !== undefined ? this.waiting.get(m.id) : undefined;
      if (m.type === 'progress') { w?.progress?.(m.received ?? 0, m.total ?? 0); return; }
      // how sure the model was, never what was said
      if (m.type === 'text' && m.asked && (m.dropped || m.text)) appLog.info('main', m.dropped ? 'speech line not kept: the model was not sure of it' : 'speech line kept', { sure: Number((m.sure ?? 0).toFixed(2)), seconds: Number((m.seconds ?? 0).toFixed(1)) });
      if (!w) return;
      this.waiting.delete(m.id!);
      if (m.type === 'error') w.fail(new Error(m.message ?? 'The speech model failed.'));
      else w.ok(m.type === 'text' ? m.text ?? '' : null);
    });
    p.on('exit', (code) => {
      appLog.write(code ? 'warn' : 'info', 'main', 'speech worker stopped', { code });
      this.proc = null; this.loaded = ''; this.loading = null;
      for (const w of this.waiting.values()) w.fail(new Error('The speech model stopped.'));
      this.waiting.clear();
      this.emit();
    });
    p.postMessage({ type: 'init', cacheDir: cacheDir(), bundledDir: bundledDir(), ortDir: nodePath() });
    this.proc = p;
    return p;
  }

  private ask<T>(msg: Record<string, unknown>, progress?: (r: number, t: number) => void): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((ok, fail) => {
      this.waiting.set(id, { ok: ok as (v: unknown) => void, fail, progress });
      this.worker().postMessage({ ...msg, id });
    });
  }

  /** Load the chosen model (downloading it the first time). */
  ensure(): Promise<void> {
    const m = speechModel(this.saved.model);
    if (this.loaded === m.id) return Promise.resolve();
    this.loading ??= (async () => {
      queueMicrotask(() => this.emit());
      const needsDownload = !this.state().installed.includes(m.id);
      if (needsDownload) { this.downloading = { id: m.id, received: 0, total: m.sizeMb * 1e6 }; this.emit(); }
      try {
        await this.ask({ type: 'load', repo: m.repo, dtype: m.dtype, download: needsDownload }, (received, total) => {
          if (!needsDownload) return;
          this.downloading = { id: m.id, received, total: total || m.sizeMb * 1e6 };
          this.emit();
        });
        if (!m.bundled && !this.saved.installed.includes(m.id)) { this.saved.installed.push(m.id); this.save(); }
        this.loaded = m.id;
        this.error = null;
      } catch (err) {
        this.error = (err as Error).message;
        appLog.warn('main', 'speech model not loaded', { model: m.id, error: this.error });
        // a library that failed while loading stays half-loaded in that process: the next try gets a new one
        this.stop();
        throw err;
      } finally {
        this.downloading = null;
        this.loading = null;
        this.emit();
      }
    })();
    return this.loading;
  }

  /** Text for one stretch of speech (16 kHz mono samples). */
  transcribe(pcm: Float32Array, sure = false): Promise<string> {
    const run = this.chain.then(async () => {
      await this.ensure();
      const m = speechModel(this.saved.model);
      return this.ask<string>({ type: 'run', pcm, budget: !!m.budget, language: this.saved.language, multilingual: !!m.multilingual, sure });
    });
    this.chain = run.catch(() => {});
    this.idleLater();
    return run;
  }

  /** Unused for a quarter of an hour: the model's process ends and its memory comes back (it loads again when needed). */
  private idle: ReturnType<typeof setTimeout> | null = null;
  private idleLater(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.waiting.size) { this.idleLater(); return; }
      appLog.info('main', 'speech model unloaded after 15 minutes unused');
      this.stop();
      this.loaded = ''; this.loading = null;
      this.emit();
    }, 15 * 60_000);
    this.idle.unref?.();
  }

  async choose(id: string): Promise<SpeechState> {
    if (!SPEECH_MODELS.some((m) => m.id === id)) throw new Error('That speech model is not offered.');
    this.saved.model = id;
    this.save();
    this.emit();
    await this.ensure();
    return this.state();
  }

  /** Remove a downloaded model's files (the one that ships with the app stays). */
  async remove(id: string): Promise<SpeechState> {
    const m = SPEECH_MODELS.find((x) => x.id === id);
    if (!m || m.bundled) throw new Error('That model ships with the app.');
    if (this.saved.model === id) { this.saved.model = DEFAULT_SPEECH_MODEL; if (this.loaded === id) { await this.ask({ type: 'unload' }).catch(() => {}); this.loaded = ''; } }
    fs.rmSync(path.join(cacheDir(), ...m.repo.split('/')), { recursive: true, force: true });
    this.saved.installed = this.saved.installed.filter((x) => x !== id);
    this.save();
    this.emit();
    return this.state();
  }

  setWords(vocabulary: unknown, language: unknown): SpeechState {
    if (Array.isArray(vocabulary)) this.saved.vocabulary = [...new Set(vocabulary.map((w) => String(w).replace(/\s+/g, ' ').trim()).filter((w) => w.length >= 2 && w.length <= 60))].slice(0, 500);
    if (typeof language === 'string') this.saved.language = /^[a-z]{0,3}$/.test(language) ? language : '';
    this.save();
    this.emit();
    return this.state();
  }

  stop(): void { this.proc?.kill(); this.proc = null; }
}

export function wireSpeech(): Speech {
  const s = new Speech();
  const wrap = async <T>(fn: () => Promise<T> | T) => { try { return { ok: true, data: await fn() }; } catch (err) { return { ok: false, error: (err as Error).message }; } };
  ipcMain.handle('speech:state', () => s.state());
  ipcMain.handle('speech:ensure', () => wrap(async () => { await s.ensure(); return s.state(); }));
  ipcMain.handle('speech:choose', (_e, id: unknown) => wrap(() => s.choose(String(id))));
  ipcMain.handle('speech:remove', (_e, id: unknown) => wrap(() => s.remove(String(id))));
  ipcMain.handle('speech:words', (_e, vocabulary: unknown, language: unknown) => wrap(() => s.setWords(vocabulary, language)));
  ipcMain.handle('speech:transcribe', (_e, pcm: unknown, sure: unknown) => wrap(() => {
    if (!(pcm instanceof Float32Array) || pcm.length < 1600 || pcm.length > 16000 * 120) throw new Error('Speech must be 0.1 to 120 seconds of 16 kHz samples.');
    return s.transcribe(pcm, sure === true);
  }));
  app.on('before-quit', () => s.stop());
  return s;
}
