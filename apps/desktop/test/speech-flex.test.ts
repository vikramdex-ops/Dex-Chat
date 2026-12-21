import test from 'node:test';
import assert from 'node:assert/strict';
import { flexDetect, flexFeatures, flexLoop, flexPieces, flexPrompt, flexRival, flexSurer, flexText, nanoPrompt, strayScript } from '../src/main/speech-flex.ts';
import { SPEECH_MODELS, DEFAULT_SPEECH_MODEL, HUB_SPEECH_MODEL, hubModelPath, speechModel } from '../src/shared/speech-models.ts';

const tone = (seconds: number, hz = 440, amp = 0.3) => Float32Array.from({ length: Math.round(seconds * 16000) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / 16000));

test('features: one column per hundredth of a second, each band levelled over the stretch', () => {
  const { mel, frames } = flexFeatures(tone(2));
  assert.equal(frames, 201);
  assert.equal(mel.length, 128 * 201);
  for (const band of [0, 40, 127]) {
    let mean = 0;
    for (let t = 0; t < frames; t++) mean += mel[band * frames + t];
    assert.ok(Math.abs(mean / frames) < 1e-3, `band ${band} is centred`);
  }
  assert.ok(mel.every(Number.isFinite));
});

test('features: a tone lands in the band for its pitch', () => {
  const peak = (hz: number) => {
    // before levelling every band is flat for a steady tone, so compare two tones: the band that differs most
    const a = flexFeatures(Float32Array.from([...tone(1, hz), ...tone(1, 100, 0.0001)]));
    let best = 0, top = -Infinity;
    for (let m = 0; m < 128; m++) { const v = a.mel[m * a.frames + 20] - a.mel[m * a.frames + 180]; if (v > top) { top = v; best = m; } }
    return best;
  };
  assert.ok(peak(300) < peak(1000) && peak(1000) < peak(4000));
});

test('features: under a second of speech is set in a second of quiet', () => {
  assert.equal(flexFeatures(tone(0.3)).frames, 101);
});

test('a phrase said four times running is caught, three times is not', () => {
  assert.equal(flexLoop([5, 9, 9, 9, 9]), 1);
  assert.equal(flexLoop([5, 9, 9, 9]), 0);
  assert.equal(flexLoop([1, 2, 3, 2, 3, 2, 3, 2, 3]), 2);
  assert.equal(flexLoop([1, 2, 3, 4, 5, 6, 7, 8]), 0);
  assert.equal(flexLoop([]), 0);
});

test('the prompt carries the language twice and the script choice; an unknown language is English', () => {
  const vocab = Array.from({ length: 200 }, (_, i) => `t${i}`);
  vocab[66] = '<|en|>'; vocab[89] = '<|hi|>'; vocab[185] = '<|ta|>';
  assert.deepEqual(flexPrompt(vocab, 'hi', false), [7, 4, 18, 89, 89, 5, 9, 11, 13, 15]);
  assert.deepEqual(flexPrompt(vocab, 'ta', true), [7, 4, 18, 185, 185, 5, 8, 11, 13, 15]);
  assert.deepEqual(flexPrompt(vocab, 'de', true), [7, 4, 18, 66, 66, 5, 8, 11, 13, 15]);
});

test('long speech is cut at the quietest place near each half minute, and nothing is lost', () => {
  const pcm = tone(70);
  pcm.fill(0, 27 * 16000, 27 * 16000 + 3200);   // a pause at 27 s
  const pieces = flexPieces(pcm);
  assert.equal(pieces.length, 3);
  assert.equal(pieces.reduce((a, p) => a + p.length, 0), pcm.length);
  assert.ok(Math.abs(pieces[0].length / 16000 - 27.1) < 0.11, 'the first cut is in the pause');
  assert.ok(pieces.every((p) => p.length <= 30 * 16000));
  assert.equal(flexPieces(tone(12)).length, 1);
});

test('word-pieces join into words', () => {
  assert.equal(flexText(['▁pump', '▁sk', 'id', '▁है'], [0, 1, 2, 3]), 'pump skid है');
});

test('Flex is offered from the hub; the model that ships with the app is still the default', () => {
  const flex = SPEECH_MODELS.find((m) => m.engine === 'flex')!;
  assert.ok(flex.fromHub && flex.multilingual && flex.credit);
  assert.equal(DEFAULT_SPEECH_MODEL, 'moonshine-base');
  assert.equal(hubModelPath(flex.id), '/speech-models/indic-flex/manifest.json');
  assert.equal(hubModelPath(flex.id, 'encoder.onnx'), '/speech-models/indic-flex/encoder.onnx');
});

test('Detect takes the likeliest of English, Hindi and Tamil, never a language outside them', () => {
  const vocab = Array.from({ length: 200 }, (_, i) => `t${i}`);
  vocab[66] = '<|en|>'; vocab[89] = '<|hi|>'; vocab[185] = '<|ta|>'; vocab[120] = '<|ur|>';
  const logits = new Float32Array(200);
  logits[120] = 9; logits[89] = 7; logits[66] = 2; logits[185] = 1;   // Urdu scores highest, but is not offered
  assert.equal(flexDetect(vocab, logits), 'hi');
  logits[185] = 8;
  assert.equal(flexDetect(vocab, logits), 'ta');
  assert.equal(flexDetect(vocab, logits, ['en']), 'en');
});

test('a close call between English and Hindi is written both ways, and the surer one is kept', () => {
  const vocab = Array.from({ length: 200 }, (_, i) => `t${i}`);
  vocab[66] = '<|en|>'; vocab[89] = '<|hi|>'; vocab[185] = '<|ta|>';
  const scores = (en: number, hi: number, ta: number) => { const l = new Float32Array(200); l[66] = en; l[89] = hi; l[185] = ta; return l; };
  // measured (en, hi, ta), 21 Dec 2026
  assert.equal(flexRival(vocab, scores(11.84, 17.02, 8.22), 'hi'), 'en', '"Ravi, please update the line list by Wednesday", an Indian voice');
  assert.equal(flexRival(vocab, scores(11.03, 25.84, 6.69), 'hi'), null, 'plain Hindi is not in doubt');
  assert.equal(flexRival(vocab, scores(17.02, 16.99, 4.3), 'en'), 'hi', 'Hindi full of English words, taken as English');
  assert.equal(flexRival(vocab, scores(20, 12, 5), 'en'), null, 'plain English is not in doubt');
  // how sure of each word-piece: written as picked, then as the other
  assert.equal(flexSurer(-0.089, -0.025), true, 'English after all');
  assert.equal(flexSurer(-0.079, -0.049), false, 'Hindi with English words stays Hindi');
});

test('Nano: letters of a language nobody chose are noticed', () => {
  assert.equal(strayScript('クリパーヘ、オロナバリン'), true);
  assert.equal(strayScript('Fir hum kul ank ki ganana karte hain, 20% résumé'), false);
});

test('Nano: the audio is padded with quiet and only whole frames are kept', () => {
  const zero = flexFeatures(tone(2), true), mirror = flexFeatures(tone(2));
  assert.equal(zero.frames, 200);
  assert.equal(mirror.frames, 201);
  assert.ok(zero.mel.every(Number.isFinite));
});

test("Nano's prompt: punctuation, verbatim, and the language, or unknown for one it does not know", () => {
  const vocab = Array.from({ length: 14000 }, (_, i) => `t${i}`);
  Object.assign(vocab, { 13764: '▁', 7: '<|startofcontext|>', 4: '<|startoftranscript|>', 5: '<|pnc|>', 221: '<|verbatim|>', 222: '<|clean|>', 62: '<|en|>', 21: '<|unklang|>' });
  assert.deepEqual(nanoPrompt(vocab, 'en'), [13764, 7, 4, 5, 221, 62]);
  assert.deepEqual(nanoPrompt(vocab, ''), [13764, 7, 4, 5, 221, 21]);
  assert.deepEqual(nanoPrompt(vocab, 'hi'), [13764, 7, 4, 5, 221, 21]);
  assert.deepEqual(nanoPrompt(vocab, 'en', true), [13764, 7, 4, 5, 222, 62]);
});

test('text: byte pieces come back as letters, and the model\'s own marks are left out', () => {
  const vocab = ['▁pump', '<0xE0>', '<0xA4>', '<0xAA>', '<|en|>', '<unk>', '▁skid'];
  assert.equal(flexText(vocab, [0, 4, 6, 5]), 'pump skid');
  assert.equal(flexText(vocab, [0, 1, 2, 3, 6]), 'pumpप skid');
});

test('Nano is the model PCs take from the hub by itself; the one that ships with the app stays the fallback', () => {
  const nano = speechModel(HUB_SPEECH_MODEL);
  assert.equal(nano.id, 'cohere-nano');
  assert.ok(nano.fromHub && nano.engine === 'nano' && nano.credit && nano.recommended);
  assert.equal(SPEECH_MODELS.filter((m) => m.recommended).length, 1);
  assert.equal(DEFAULT_SPEECH_MODEL, 'moonshine-base');
});

test('the worker loads the ONNX runtime with require, which finds it in resources/ort in the installed app', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../src/main/speech-worker.ts', import.meta.url), 'utf8');
  // import() of the runtime skips the resolver that points at resources/ort: the installed app
  // then said "Cannot find package 'onnxruntime-node'" and Nano and Flex never loaded
  assert.doesNotMatch(src, /import\(\s*['"]onnxruntime-node/);
  assert.match(src, /createRequire\([^)]*\)\('onnxruntime-node'\)/);
});
