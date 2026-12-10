// Where speech starts and stops in a voice (16 kHz, 100 ms pieces): loud enough above the room's
// own noise for a moment starts a stretch; most of a second of quiet ends it. A stretch that runs
// past 20 s is cut at its quietest moment, so the words come out while someone talks on.

export interface Stretch { pcm: Float32Array; at: number; endAt: number }

const PIECE_MS = 100;
const START_PIECES = 2;
const END_QUIET_MS = 700;
const PRE_PIECES = 3;
const MAX_MS = 20_000;
const MIN_SPEECH_MS = 400;

const rms = (x: Float32Array) => { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i]; return Math.sqrt(s / (x.length || 1)); };

export class Segmenter {
  private floor = 0.004;
  private speaking = false;
  private loud = 0;
  private quietMs = 0;
  private speechMs = 0;
  private pre: Float32Array[] = [];
  private parts: Array<{ x: Float32Array; level: number }> = [];
  private startAt = 0;

  /** One 100 ms piece, heard at `at` (the end of the piece); a finished stretch, or null. */
  push(x: Float32Array, at: number): Stretch | null {
    const level = rms(x);
    // the room's noise: follows quiet down quickly and loudness up slowly
    this.floor = level < this.floor ? this.floor * 0.8 + level * 0.2 : this.floor * 0.995 + Math.min(level, this.floor * 4) * 0.005;
    const voiced = level > Math.max(0.006, this.floor * 3);
    if (!this.speaking) {
      this.pre.push(x);
      if (this.pre.length > PRE_PIECES) this.pre.shift();
      this.loud = voiced ? this.loud + 1 : 0;
      if (this.loud < START_PIECES) return null;
      this.speaking = true;
      this.parts = this.pre.map((p) => ({ x: p, level: rms(p) }));
      this.pre = [];
      this.startAt = at - this.parts.length * PIECE_MS;
      this.speechMs = this.loud * PIECE_MS;
      this.quietMs = 0;
      return null;
    }
    this.parts.push({ x, level });
    if (voiced) { this.quietMs = 0; this.speechMs += PIECE_MS; } else this.quietMs += PIECE_MS;
    if (this.quietMs >= END_QUIET_MS) return this.finish(at, this.parts.length - Math.max(0, this.quietMs / PIECE_MS - 2));
    if (this.parts.length * PIECE_MS >= MAX_MS) {
      // cut at the quietest piece of the last three seconds, and carry on from there
      const from = Math.max(1, this.parts.length - 30);
      let cut = this.parts.length;
      let low = Infinity;
      for (let i = from; i < this.parts.length; i++) if (this.parts[i].level < low) { low = this.parts[i].level; cut = i + 1; }
      const rest = this.parts.slice(cut);
      const out = this.finish(this.startAt + cut * PIECE_MS, cut);
      if (rest.length) {
        this.speaking = true;
        this.parts = rest;
        this.startAt = at - rest.length * PIECE_MS;
        this.speechMs = rest.filter((p) => p.level > Math.max(0.006, this.floor * 3)).length * PIECE_MS;
        this.quietMs = 0;
      }
      return out;
    }
    return null;
  }

  /** What is being said now, so far (live text while dictating), or null between sentences. */
  open(): Float32Array | null {
    if (!this.speaking || !this.parts.length) return null;
    const pcm = new Float32Array(this.parts.length * 1600);
    this.parts.forEach((p, i) => pcm.set(p.x, i * 1600));
    return pcm;
  }

  /** The voice stopped (left, muted for good, the meeting ended): what was being said, if anything. */
  flush(at: number): Stretch | null {
    return this.speaking ? this.finish(at, this.parts.length) : null;
  }

  private finish(at: number, keep: number): Stretch | null {
    const parts = this.parts.slice(0, Math.max(0, Math.round(keep)));
    const speech = this.speechMs;
    this.speaking = false; this.parts = []; this.loud = 0; this.quietMs = 0; this.speechMs = 0;
    if (speech < MIN_SPEECH_MS || !parts.length) return null;
    const pcm = new Float32Array(parts.length * 1600);
    parts.forEach((p, i) => pcm.set(p.x, i * 1600));
    return { pcm, at: this.startAt, endAt: Math.min(at, this.startAt + parts.length * PIECE_MS) };
  }
}

/** What speech models write for noise or a breath: nothing worth keeping. */
const NOISE = /^(?:\W*|(?:thank you|thanks|thanks for watching|you|bye|okay|uh|um|hmm|mm|ah|oh|the|a|so|and|yeah)[.!?]*)$/i;
export const worthKeeping = (text: string, ms: number): boolean => {
  const t = text.trim();
  if (!t) return false;
  if (ms < 1500 && NOISE.test(t)) return false;
  // a clipped scrap ("W", "Ag"): one short word with no meaning on its own
  if (!/\s/.test(t) && t.replace(/\W/g, '').length < 4) return false;
  // a model stuck on one word: "the the the the"
  const w = t.toLowerCase().split(/\s+/);
  return !(w.length >= 6 && new Set(w).size <= 2);
};

/**
 * A model stuck in a loop writes one phrase over and over ("I'm good at it. I'm good at it. I'm
 * good at it."). A phrase of up to eight words said three or more times in a row is kept once, and
 * so is a phrase of three or more words said twice in a row ("I don't know what to do. I don't know
 * what to do."). A word or two said twice is left alone, because people do say "no, no" and
 * "very, very".
 */
export const onceOnly = (text: string): string => {
  const words = text.trim().split(/\s+/);
  const same = words.map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, ''));
  const out: string[] = [];
  for (let i = 0; i < words.length;) {
    let skipped = false;
    for (let n = 1; n <= 8 && i + n * 2 <= words.length; n++) {
      let reps = 1;
      while (i + (reps + 1) * n <= words.length && same.slice(i, i + n).every((w, k) => w && w === same[i + reps * n + k])) reps++;
      if (reps >= (n >= 3 ? 2 : 3)) { out.push(...words.slice(i + (reps - 1) * n, i + reps * n)); i += reps * n; skipped = true; break; }
    }
    if (!skipped) out.push(words[i++]);
  }
  return out.join(' ');
};
