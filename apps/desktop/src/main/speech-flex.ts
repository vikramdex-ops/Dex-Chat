// Two speech models of the same shape on the native ONNX runtime, each as three graphs made from the
// official weights and quantised to 8 bits: the encoder, the cross-attention cache, and a decoder
// that takes its own cache back in one tensor.
//   'nano'  Cohere Transcribe 2 Nano (Cohere, Apache 2.0): English and 13 other languages; Hindi
//           comes out in English letters. See docs/SPEECH-NANO.md.
//   'flex'  Indic Transcribe Flex (Bodhan AI / AI4Bharat, built on NVIDIA Canary 1B v2): Indian
//           English, Hindi, Tamil and the other Indian languages. See docs/SPEECH-FLEX.md.
// This file is the audio front end and the loop that picks one word-piece at a time; it has no
// dependency of its own.
import path from 'node:path';
import fs from 'node:fs';

export const FLEX_FILES = ['encoder.onnx', 'cross_kv.onnx', 'decoder_kv.onnx', 'vocab.json'] as const;

const SR = 16000, NFFT = 512, HOP = 160, WIN = 400, NMEL = 128;
const HEAD_DIM = 128;
const EOS = 3, PAD = 2;   // the same in both models

export type EngineKind = 'flex' | 'nano';
/** Decoder layers and cache heads; whether the audio is padded with quiet (Cohere) or mirrored (Canary). */
const SPECS: Record<EngineKind, { layers: number; kvHeads: number; zeroPad: boolean }> = {
  flex: { layers: 24, kvHeads: 8, zeroPad: false },
  nano: { layers: 4, kvHeads: 4, zeroPad: true },
};
/** The model's attention was trained on stretches up to about half a minute. */
const MAX_SECONDS = 30;

// ---- audio features: 128 log-mel bands, the same numbers as the model's own front end ----

const hann = (() => {
  const w = new Float64Array(NFFT);
  for (let i = 0; i < WIN; i++) w[i + (NFFT - WIN) / 2] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1));
  return w;
})();
const hzToMel = (f: number) => (f < 1000 ? f / (200 / 3) : 15 + Math.log(f / 1000) / (Math.log(6.4) / 27));
const melToHz = (m: number) => (m < 15 ? m * (200 / 3) : 1000 * Math.exp((Math.log(6.4) / 27) * (m - 15)));
/** Slaney mel filters, 0 to 8000 Hz (librosa's defaults, which the model was trained with). */
const filters = (() => {
  const lo = hzToMel(0), hi = hzToMel(8000);
  const pts = Array.from({ length: NMEL + 2 }, (_, i) => melToHz(lo + ((hi - lo) * i) / (NMEL + 1)));
  const bins = NFFT / 2 + 1;
  return Array.from({ length: NMEL }, (_, m) => {
    const row = new Float64Array(bins), a = pts[m], c = pts[m + 1], b = pts[m + 2], norm = 2 / (b - a);
    for (let k = 0; k < bins; k++) { const f = (k * SR) / NFFT; row[k] = Math.max(0, Math.min((f - a) / (c - a), (b - f) / (b - c))) * norm; }
    return row;
  });
})();
const rev = (() => {
  const r = new Uint16Array(NFFT);
  for (let i = 0; i < NFFT; i++) { let v = 0; for (let b = 0; b < 9; b++) v |= ((i >> b) & 1) << (8 - b); r[i] = v; }
  return r;
})();
const cosT = Float64Array.from({ length: NFFT / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / NFFT));
const sinT = Float64Array.from({ length: NFFT / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / NFFT));

function fft(re: Float64Array, im: Float64Array): void {
  for (let i = 0; i < NFFT; i++) {
    const j = rev[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let size = 2; size <= NFFT; size <<= 1) {
    const half = size >> 1, step = NFFT / size;
    for (let s = 0; s < NFFT; s += size) {
      for (let k = 0; k < half; k++) {
        const c = cosT[k * step], sn = -sinT[k * step], a = s + k, b = a + half;
        const tr = re[b] * c - im[b] * sn, ti = re[b] * sn + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}

/**
 * 16 kHz mono samples to the model's features: `frames` columns of 128 bands, band by band.
 * `zeroPad` (Cohere's front end): the ends are padded with quiet, and only the frames that lie
 * wholly inside the audio are kept.
 */
export function flexFeatures(samples: Float32Array, zeroPad = false): { mel: Float32Array; frames: number } {
  let pcm = samples;
  if (pcm.length < SR) { const p = new Float32Array(SR); p.set(pcm, (SR - pcm.length) >> 1); pcm = p; }   // under a second: centred in a second of quiet
  const n = pcm.length, pre = new Float64Array(n), x = new Float64Array(n + NFFT);
  pre[0] = pcm[0];
  for (let i = 1; i < n; i++) pre[i] = pcm[i] - 0.97 * pcm[i - 1];
  if (!zeroPad) for (let i = 0; i < NFFT / 2; i++) { x[i] = pre[NFFT / 2 - i]; x[NFFT / 2 + n + i] = pre[n - 2 - i]; }   // mirrored at both ends
  x.set(pre, NFFT / 2);
  const frames = (zeroPad ? 0 : 1) + Math.floor(n / HOP), mel = new Float32Array(NMEL * frames);
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT), power = new Float64Array(NFFT / 2 + 1);
  for (let t = 0; t < frames; t++) {
    for (let i = 0; i < NFFT; i++) { re[i] = x[t * HOP + i] * hann[i]; im[i] = 0; }
    fft(re, im);
    for (let k = 0; k <= NFFT / 2; k++) power[k] = re[k] * re[k] + im[k] * im[k];
    for (let m = 0; m < NMEL; m++) {
      const row = filters[m];
      let s = 0;
      for (let k = 0; k <= NFFT / 2; k++) s += row[k] * power[k];
      mel[m * frames + t] = Math.log(s + 2 ** -24);
    }
  }
  for (let m = 0; m < NMEL; m++) {   // each band: zero mean, unit spread over the stretch
    let mean = 0;
    for (let t = 0; t < frames; t++) mean += mel[m * frames + t];
    mean /= frames;
    let v = 0;
    for (let t = 0; t < frames; t++) v += (mel[m * frames + t] - mean) ** 2;
    const sd = Math.sqrt(v / Math.max(1, frames - 1)) + 1e-5;
    for (let t = 0; t < frames; t++) mel[m * frames + t] = (mel[m * frames + t] - mean) / sd;
  }
  return { mel, frames };
}

/**
 * The model sometimes falls into saying one word or phrase over and over ("Okay Okay Okay ...").
 * The length of a phrase (1 to 6 word-pieces) that now ends the output four times running, or 0.
 */
export function flexLoop(out: number[]): number {
  for (let n = 1; n <= 6; n++) {
    if (out.length < n * 4) return 0;
    let same = true;
    for (let i = 0; i < n * 3 && same; i++) same = out[out.length - 1 - i] === out[out.length - 1 - i - n];
    if (same) return n;
  }
  return 0;
}

/**
 * The ten word-pieces the decoder starts from: the language spoken (twice: heard and written), and
 * whether English words inside the sentence stay in Latin letters (`mixed`) or are spelt in the
 * language's own script.
 */
export function flexPrompt(vocab: string[], language: string, mixed: boolean): number[] {
  const tag = (l: string) => vocab.indexOf(`<|${l}|>`);
  const lang = tag(language) >= 0 ? tag(language) : tag('en');
  return [7, 4, 18, lang, lang, 5, mixed ? 8 : 9, 11, 13, 15];
}

/** The languages Cohere Transcribe 2 knows; any other (Hindi, Tamil, Detect) lets it choose for itself. */
export const NANO_LANGUAGES = ['ar', 'de', 'el', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'vi', 'zh'];

/** Cohere's six-piece prompt: punctuation on, verbatim or clean, and the language or "unknown". */
export function nanoPrompt(vocab: string[], language: string, clean = false): number[] {
  const lang = NANO_LANGUAGES.includes(language) ? language : 'unklang';
  return ['▁', '<|startofcontext|>', '<|startoftranscript|>', '<|pnc|>', clean ? '<|clean|>' : '<|verbatim|>', `<|${lang}|>`].map((t) => vocab.indexOf(t));
}

/** The languages Detect chooses between. Left open, the model mistakes Hindi for its neighbours (Chhattisgarhi, Bhojpuri, Urdu). */
export const FLEX_DETECT = ['en', 'hi', 'ta'];

/**
 * Which language a stretch is in: the model is asked, after the first three word-pieces of its
 * prompt, which language mark comes next, and the likeliest of the ones allowed is taken.
 */
export function flexDetect(vocab: string[], logits: ArrayLike<number>, allowed: string[] = FLEX_DETECT): string {
  let best = allowed[0] ?? 'en', top = -Infinity;
  for (const l of allowed) {
    const id = vocab.indexOf(`<|${l}|>`);
    if (id >= 0 && logits[id] > top) { top = logits[id]; best = l; }
  }
  return best;
}

/**
 * Indian English often scores a little higher as Hindi, and was then written half in Hindi letters
 * ("द nozzle loads on द feed pump"); Hindi full of English words scores close to English too. When
 * the two are this close the stretch is written both ways (flexSurer). Measured 21 Dec 2026: Indian
 * English taken as Hindi was at most 5.3 ahead, plain Hindi and Tamil at least 15.
 */
const CLOSE_NATIVE = 8, CLOSE_ENGLISH = 4;
/** The other language worth trying as well as `picked`, or null when the choice is clear. */
export function flexRival(vocab: string[], logits: ArrayLike<number>, picked: string): string | null {
  const score = (l: string) => { const id = vocab.indexOf(`<|${l}|>`); return id < 0 ? -Infinity : logits[id]; };
  const other = picked === 'en' ? flexDetect(vocab, logits, FLEX_DETECT.filter((l) => l !== 'en')) : 'en';
  return score(picked) - score(other) < (picked === 'en' ? CLOSE_ENGLISH : CLOSE_NATIVE) ? other : null;
}
/**
 * Of the two, the rival only when the model was clearly surer of it. Written in its own language,
 * wrongly picked English gained 0.063 or more a word-piece; Hindi with English words, written as
 * English, never more than 0.029.
 */
export const flexSurer = (picked: number, rival: number): boolean => rival - picked > 0.045;

/** Letters Nano falls into when it takes Hindi or Tamil for Japanese, Chinese, Korean, Arabic or Greek. */
export const strayScript = (text: string): boolean => /[\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Han}\p{sc=Hangul}\p{sc=Arabic}\p{sc=Greek}]/u.test(text);

/** Speech longer than half a minute, cut at the quietest tenth of a second near each half-minute. */
export function flexPieces(pcm: Float32Array, maxSeconds = MAX_SECONDS): Float32Array[] {
  const max = maxSeconds * SR;
  if (pcm.length <= max) return [pcm];
  const out: Float32Array[] = [];
  let from = 0;
  while (pcm.length - from > max) {
    const lo = from + max - 5 * SR, hi = from + max, step = SR / 10;
    let best = hi, quiet = Infinity;
    for (let s = lo; s + step <= hi; s += step) {
      let e = 0;
      for (let i = s; i < s + step; i++) e += pcm[i] * pcm[i];
      if (e < quiet) { quiet = e; best = s + step / 2; }
    }
    out.push(pcm.subarray(from, best));
    from = best;
  }
  out.push(pcm.subarray(from));
  return out;
}

/**
 * Word-pieces to text: the pieces joined, with the model's word mark turned into a space. Byte
 * pieces (<0xE0>, for letters outside the vocabulary) are put back together as UTF-8; the model's
 * own marks (<|...|>, <unk>, <pad>) are left out.
 */
export function flexText(vocab: string[], ids: number[]): string {
  let out = '';
  const bytes: number[] = [];
  const flush = () => { if (bytes.length) { out += Buffer.from(bytes).toString('utf8'); bytes.length = 0; } };
  for (const i of ids) {
    const t = vocab[i] ?? '';
    const b = /^<0x([0-9A-F]{2})>$/.exec(t);
    if (b) { bytes.push(parseInt(b[1], 16)); continue; }
    flush();
    if (!/^<\|.*\|>$|^<(unk|pad)>$/.test(t)) out += t;
  }
  flush();
  return out.replace(/▁/g, ' ').replace(/\s+/g, ' ').trim();
}

// ---- the model ----

interface Tensor { data: Float32Array; dims: readonly number[] }
interface Session { run(feeds: Record<string, unknown>): Promise<Record<string, Tensor>>; release?(): Promise<void> }
export interface OrtLike {
  InferenceSession: { create(file: string, opts: Record<string, unknown>): Promise<Session> };
  Tensor: new (type: string, data: Float32Array | BigInt64Array, dims: number[]) => unknown;
}

export class Flex {
  private readonly ort: OrtLike;
  private readonly vocab: string[];
  private readonly enc: Session;
  private readonly cross: Session;
  private readonly dec: Session;
  private readonly kind: EngineKind;
  /** Floats one position of the decoder's cache takes (a key and a value for each layer and head). */
  private readonly cacheSize: number;

  private constructor(ort: OrtLike, vocab: string[], enc: Session, cross: Session, dec: Session, kind: EngineKind) {
    this.ort = ort; this.vocab = vocab; this.enc = enc; this.cross = cross; this.dec = dec; this.kind = kind;
    this.cacheSize = SPECS[kind].layers * 2 * SPECS[kind].kvHeads * HEAD_DIM;
  }

  static async load(ort: OrtLike, dir: string, threads: number, kind: EngineKind = 'flex'): Promise<Flex> {
    const vocab = JSON.parse(fs.readFileSync(path.join(dir, 'vocab.json'), 'utf-8')) as string[];
    // no memory pools: they held 0.3 GB more for about 6% of the speed (measured, i7-6700)
    const opts = { executionProviders: ['cpu'], intraOpNumThreads: threads, interOpNumThreads: 1, enableCpuMemArena: false, enableMemPattern: false };
    const enc = await ort.InferenceSession.create(path.join(dir, 'encoder.onnx'), opts);
    const cross = await ort.InferenceSession.create(path.join(dir, 'cross_kv.onnx'), opts);
    const dec = await ort.InferenceSession.create(path.join(dir, 'decoder_kv.onnx'), opts);
    return new Flex(ort, vocab, enc, cross, dec, kind);
  }

  /**
   * Text for one stretch of speech, how sure the model was (the mean log-probability of its
   * word-pieces) and the language it was written in. No language given: the model chooses one for
   * each piece (FLEX_DETECT).
   */
  async run(pcm: Float32Array, language: string, mixed = true): Promise<{ text: string; sure: number; language: string }> {
    const texts: string[] = [];
    let sum = 0, steps = 0, spoken = language;
    for (const piece of flexPieces(pcm)) {
      const r = await this.piece(piece, language, mixed);
      if (r.ids.length) texts.push(flexText(this.vocab, r.ids));
      sum += r.sum; steps += r.steps;
      if (!language && r.ids.length) spoken = spoken || r.language;
    }
    return { text: texts.join(' ').trim(), sure: steps ? sum / steps : 0, language: spoken || 'en' };
  }

  private async piece(pcm: Float32Array, asked: string, mixed: boolean): Promise<{ ids: number[]; sum: number; steps: number; language: string }> {
    const { ort } = this;
    const { mel, frames } = flexFeatures(pcm, SPECS[this.kind].zeroPad);
    const heard = (await this.enc.run({ feats: new ort.Tensor('float32', mel, [1, NMEL, frames]) })).hidden_states;
    const cross = (await this.cross.run({ encoder_hidden_states: heard })).cross;
    // a budget for the words, as for the other models: speech has no more than eight word-pieces a second
    const budget = Math.min(500, Math.ceil((pcm.length / SR) * 8) + 16);
    const CACHE = this.cacheSize, { layers, kvHeads } = SPECS[this.kind];
    const cache = new Float32Array((10 + budget) * CACHE);
    let held = 0;
    const step = async (ids: number[]): Promise<Float32Array> => {
      const r = await this.dec.run({
        input_ids: new ort.Tensor('int64', BigInt64Array.from(ids, (v) => BigInt(v)), [1, ids.length]),
        past: new ort.Tensor('float32', cache.subarray(0, held * CACHE), [held, layers * 2, kvHeads, HEAD_DIM]),
        cross,
      });
      cache.set(r.new.data, held * CACHE);
      held += ids.length;
      return r.logits.data;
    };
    /** The words, written after `next` (what is left of the prompt), with `from` places of it already read. */
    const write = async (language: string, next: number[], from: number) => {
      const ids: number[] = [];
      let sum = 0, steps = 0;
      held = from;
      for (let n = 0; n < budget; n++) {
        const logits = await step(next);
        let best = 0;
        for (let i = 1; i < logits.length; i++) if (logits[i] > logits[best]) best = i;
        if (best === EOS || best === PAD) break;
        let spread = 0;
        for (let i = 0; i < logits.length; i++) spread += Math.exp(logits[i] - logits[best]);
        sum += -Math.log(spread); steps++;
        ids.push(best);
        next = [best];
        const loop = flexLoop(ids);
        if (loop) { ids.length -= loop * 3; break; }   // said four times: kept once, and the stretch ends there
      }
      return { ids, sum, steps, language };
    };
    if (this.kind === 'nano') {
      // it chooses the language itself; Hindi or Tamil it took for Japanese is written again in English letters
      const r = await write(asked, nanoPrompt(this.vocab, asked), 0);
      return !NANO_LANGUAGES.includes(asked) && strayScript(flexText(this.vocab, r.ids)) ? write('en', nanoPrompt(this.vocab, 'en'), 0) : r;
    }
    if (asked) return write(asked, flexPrompt(this.vocab, asked, mixed), 0);
    // no language given: the start of the prompt goes in alone, the model names the language, and the rest follows
    const start = await step(flexPrompt(this.vocab, 'en', mixed).slice(0, 3));
    const picked = flexDetect(this.vocab, start), rival = flexRival(this.vocab, start, picked);
    const as = (l: string) => write(l, flexPrompt(this.vocab, l, mixed).slice(3), 3);
    const r = await as(picked);
    if (!rival || !r.steps) return r;
    const q = await as(rival);
    return q.steps && flexSurer(r.sum / r.steps, q.sum / q.steps) ? q : r;
  }

  async dispose(): Promise<void> {
    for (const s of [this.enc, this.cross, this.dec]) await s.release?.().catch(() => {});
  }
}
