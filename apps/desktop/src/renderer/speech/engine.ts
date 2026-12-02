// Speech to text on this PC, as the window uses it: the model's state, voices tapped into
// stretches of speech, and text for each stretch (written in the model's own process, speech.ts in
// main). The vocabulary (the office's list, this person's own words, and colleagues' names) puts
// names the way the office writes them.
import { useSyncExternalStore } from 'react';
import { applyVocab, prepareVocab } from '@dex/core';
import type { Vocab } from '@dex/core';
import type { SpeechState } from '../../shared/speech-models.ts';
import { Segmenter, worthKeeping } from './segment.ts';
import type { Stretch } from './segment.ts';
import workletUrl from './tap-worklet.js?url';

export const speechAvailable = (): boolean => !!window.dex.speech;

// ------------------------------------------------------------------ the model's state
let state: SpeechState | null = null;
const subs = new Set<() => void>();
let wired = false;
function wire(): void {
  if (wired || !window.dex.speech) return;
  wired = true;
  window.dex.speech.onState((s) => { state = s; for (const f of subs) f(); });
  void window.dex.speech.state().then((s) => { state = s; for (const f of subs) f(); });
}
export function useSpeechState(): SpeechState | null {
  wire();
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state);
}
export const speechStateNow = (): SpeechState | null => { wire(); return state; };

// ------------------------------------------------------------------ the vocabulary
let officeWords: string[] = [];
let officeAt = 0;
let vocab: Vocab = prepareVocab([]);
let vocabKey = '';
/** The office's list (read from the hub at most every ten minutes), this person's, and these names. */
export async function vocabulary(names: string[]): Promise<Vocab> {
  if (Date.now() - officeAt > 600_000) {
    officeAt = Date.now();
    officeWords = await window.dex.request('speech.vocabulary', {}).then((r) => r.words, () => officeWords);
  }
  const mine = speechStateNow()?.vocabulary ?? [];
  // first names and whole names both ("Meera", "Meera Nair")
  const people = names.flatMap((n) => [n, n.split(/\s+/)[0]]).filter((n) => n.length >= 3);
  const key = JSON.stringify([officeWords, mine, people]);
  if (key !== vocabKey) { vocab = prepareVocab([...officeWords, ...mine, ...people]); vocabKey = key; }
  return vocab;
}

/** Text for a stretch of speech, cleaned of what models write for noise; '' when nothing was said. */
export async function transcribe(s: Stretch, v?: Vocab): Promise<string> {
  const text = await window.dex.speech!.transcribe(s.pcm);
  if (!worthKeeping(text, s.endAt - s.at)) return '';
  return v ? applyVocab(text, v) : text;
}

// ------------------------------------------------------------------ voices
let ctx: AudioContext | null = null;
let workletReady: Promise<void> | null = null;
let sink: GainNode | null = null;
let taps = 0;

async function context(): Promise<AudioContext> {
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
  workletReady ??= ctx.audioWorklet.addModule(new URL(workletUrl, location.href).href);
  await workletReady;
  if (!sink) { sink = ctx.createGain(); sink.gain.value = 0; sink.connect(ctx.destination); }
  return ctx;
}

export interface Tap { stop(): void }

/**
 * Follow a voice and hand each stretch of speech to `onStretch`. The track's own state is
 * respected: a muted microphone (a disabled track) is silence, so nothing is written.
 */
export async function tapVoice(track: MediaStreamTrack, onStretch: (s: Stretch) => void): Promise<Tap> {
  const c = await context();
  const src = c.createMediaStreamSource(new MediaStream([track]));
  const node = new AudioWorkletNode(c, 'dex-speech-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
  const seg = new Segmenter();
  node.port.onmessage = (e: MessageEvent<Float32Array>) => {
    const s = seg.push(e.data, Date.now());
    if (s) onStretch(s);
  };
  src.connect(node);
  node.connect(sink!);
  taps++;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    const s = seg.flush(Date.now());
    if (s) onStretch(s);
    try { src.disconnect(); node.disconnect(); node.port.onmessage = null; } catch { /* gone */ }
    track.removeEventListener('ended', stop);
    if (--taps === 0) { const old = ctx; ctx = null; workletReady = null; sink = null; void old?.close().catch(() => {}); }
  };
  track.addEventListener('ended', stop);
  return { stop };
}

/** Record from the microphone until stopped (dictation, the composer's mic button). */
export async function dictate(onText: (text: string) => void, onLevel?: (on: boolean) => void): Promise<() => Promise<void>> {
  const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const track = mic.getAudioTracks()[0];
  let pending = Promise.resolve();
  const v = await vocabulary([]);
  const tap = await tapVoice(track, (s) => {
    onLevel?.(true);
    pending = pending.then(async () => { const t = await transcribe(s, v).catch(() => ''); if (t) onText(t); onLevel?.(false); });
  });
  return async () => { tap.stop(); for (const t of mic.getTracks()) t.stop(); await pending; };
}

// ------------------------------------------------------------------ recordings and voice notes
const fileTexts = new Map<string, string>();

/** 16 kHz mono samples of an audio or video file (the browser decodes and resamples it). */
async function samplesOf(url: string): Promise<Float32Array> {
  const bytes = await (await fetch(url)).arrayBuffer();
  const probe = new OfflineAudioContext(1, 16000, 16000);
  const buf = await probe.decodeAudioData(bytes);
  if (buf.sampleRate === 16000 && buf.numberOfChannels === 1) return buf.getChannelData(0);
  const ctx = new OfflineAudioContext(1, Math.ceil(buf.duration * 16000), 16000);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0);
}

/**
 * The words in a recorded file, as lines with where they start (ms from the start). Cut where the
 * speaker pauses, the same way a live voice is; kept for the session so it is written once.
 */
export async function transcribeFile(key: string, url: string, onLine?: (l: { at: number; text: string }) => void): Promise<Array<{ at: number; text: string }>> {
  const cached = fileTexts.get(key);
  if (cached !== undefined) return JSON.parse(cached) as Array<{ at: number; text: string }>;
  await window.dex.speech!.ensure();
  const pcm = await samplesOf(url);
  const v = await vocabulary([]);
  const seg = new Segmenter();
  const out: Array<{ at: number; text: string }> = [];
  const write = async (s: Stretch | null) => {
    if (!s) return;
    const text = await transcribe(s, v).catch(() => '');
    if (!text) return;
    const line = { at: s.at, text };
    out.push(line);
    onLine?.(line);
  };
  for (let i = 0; i + 1600 <= pcm.length; i += 1600) await write(seg.push(pcm.slice(i, i + 1600), (i + 1600) / 16));
  await write(seg.flush(pcm.length / 16));
  fileTexts.set(key, JSON.stringify(out));
  return out;
}
