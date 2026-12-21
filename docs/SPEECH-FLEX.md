# Indic Transcribe Flex in Dexterity Connect

A speech model for Indian English, Hindi and Tamil, including sentences that mix English words
into Hindi or Tamil. It is offered in the speech model chooser for anyone who needs Hindi or Tamil script. Since
11 December 2026 the model PCs take by themselves is Cohere Transcribe 2 Nano
(docs/SPEECH-NANO.md), which is more accurate in English; Moonshine Base still ships with the app.

Built with Indic-Transcribe-Flex from Bodhan AI / AI4Bharat, on NVIDIA Canary 1B v2 (CC BY 4.0).

## What it is

- Source: `bodhan-ai/indic-transcribe-flex` on Hugging Face, 4.9 GB, PyTorch only, behind a sign-in.
- Our copy: three ONNX graphs made from the official weights and quantised to 8 bits, 1.23 GB in
  all. It runs on `onnxruntime-node`, the runtime the app already ships. No Python on any PC.
- Engine: `apps/desktop/src/main/speech-flex.ts` (audio features, the word-by-word loop, the
  repeated-phrase guard). The speech worker loads it when the chosen model has `engine: 'flex'`.

## How a PC gets it

The model is too big for the installer and its source needs a sign-in, so the office's hub holds
one copy and a PC takes it from the hub over the office network when someone chooses it.

1. Put the six files in `<hub data folder>/speech-models/indic-flex/`:
   `encoder.onnx`, `cross_kv.onnx`, `decoder_kv.onnx`, `vocab.json`, `LICENSE.md`, `NOTICE.md`.
2. Nothing else. The hub lists the files with their SHA-512 at
   `/speech-models/indic-flex/manifest.json` and serves them; no restart is needed.
3. On a PC: Settings, speech model, Indic Transcribe Flex. The app checks every file against
   the hub's list before using it.
4. A PC that took Flex by itself (release 0.1.26121009) and whose person never chose a model
   moves to Nano by itself, and Flex's files are removed from it. Someone who chose Flex keeps it.

A hub without the files answers 404 and the app says the hub does not hold the model yet.
Through the internet gateway the download is not offered: it is office network only.

**Not done:** nothing puts the files on a hub automatically. That needs a place to fetch them
from, which is the owner's decision (see "Open decisions").

## How it was built

`tools/speech-flex/build.py <official folder> <work folder> <output folder>` does all of it:

| Stage | What | Why |
|---|---|---|
| encoder | The encoder as one graph | Matches the original to 2e-6 at three audio lengths |
| decoder | Cross-attention cache, and a decoder that takes its cache back as one tensor | Matches the original to about 1e-3; 8 bits here loses nothing |
| quantise | 8-bit arithmetic for every encoder matrix multiply except 64 | See below |
| store | The remaining full-precision weights stored as 8 bits, widened when used | 1.59 GB to 1.23 GB, same results |
| words | Word-piece list, licence, credit | |

What was measured on the way (i7-6700, 82 test clips):

- **Signed 8-bit weights are wrong on older Intel CPUs.** A community build with signed weights
  wrote fluent nonsense on this CPU (AVX2 without VNNI). Ours uses unsigned weights.
- **Quantising everything triples the error rate.** The decoder and the attention layers lose
  nothing. All the damage comes from the second half of each encoder feed-forward block (64
  layers): a few of their input channels are 20 to 30 times larger than the rest. Rebalancing the
  channels did not recover it, and those layers are only about 15% of encoder time, so they keep
  full-precision arithmetic.
- **Speed is bounded by the decoder**, about 35 to 50 ms per word-piece: each one reads all 340 MB
  of decoder weights. Three other arrangements of that multiply were 4 to 8 times slower.
- **Memory pools off** saves 0.3 GB for about 6% of the speed.

## Results

Word error rate, lower is better. Same 82 clips for both columns.

| Test | Official model | Our copy |
|---|---|---|
| Indian English, lectures (NPTEL) | 12.9% | 12.1% |
| Hindi, read speech (FLEURS), native script | 15.0% | 14.1% |
| Tamil, read speech (FLEURS), native script | 17.2% | 16.7% |
| Hindi with English words (MUCS), mixed script | 36.6% | 35.3% |
| Office noise, invented words per minute | 3 | 3 |
| Download | 4.9 GB | 1.23 GB |
| Memory while writing | 5.1 GB | 1.6 GB |
| Work per second of speech | 0.70 to 1.0 | 0.37 to 0.39 |

Moonshine Base on the same clips: Indian English 34.4%, Hindi and Tamil not usable (English
only), 0.09 work per second, 0.6 GB.

## Limits, stated plainly

- **No real office voices were tested.** The piping-vocabulary and mixed Tamil clips are
  synthetic speech; real Tamil-English mixing is untested.
- **Speed was measured on one busy PC.** It is about four times slower than Moonshine. Live
  captions will trail the speaker more than with Moonshine.
- **Detect chooses English, Hindi or Tamil for each sentence** (the model's own language scores,
  limited to those three). Measured on the 82 clips: single-language sentences right 55 times in
  56; Hindi sentences carrying English words taken as English 3 times in 10, and those come out
  badly (that set goes from 35.3% to 54.9%). English sentences with an occasional Hindi or Tamil
  phrase are in no test set: untested.
- **A close call is written both ways** (21 Dec 2026). Indian English voices (Windows' Heera and
  Ravi) were taken as Hindi 17 times in 25, by a narrow lead, and came out half in Hindi letters
  ("द nozzle loads on द feed pump"). When English and Hindi or Tamil score close, the stretch is
  now written in both and the other one is kept only when the model is clearly surer of it. On 143
  clips, 111 of them not used to choose the rule: 142 right, all 62 English ones among them, and 39
  of 40 Hindi clips full of English words. A close call costs a second writing of the words, not of
  the listening. Once two of a person's close calls in a row were English, the next is written in English
  first and the second writing is left out when the model is sure of it: side by side with the code before,
  25 sentences by the same Indian English voices took 13% more work. The price: of 83 Hindi and
  mixed Hindi-English recordings, each put right after such English, 4 came out in English letters
  ("General tab mein print…").
- **Detect does not lean towards Hindi when unsure**, on purpose: English written under the Hindi
  setting has its words spelt in Hindi letters (12.1% becomes 36.6%). Under Tamil it survives
  (14.7%). An office that mostly speaks Hindi should set Hindi in the speech settings.
- **The sureness check does not drop lines for this model.** The bar that drops unsure lines in a
  meeting was measured for Moonshine only.
- **Mixed script is always on:** English words inside Hindi or Tamil stay in Latin letters.

## Licence

Indic Open Model License v1.0 (full text ships with the model as `LICENSE.md`). In short: use,
quantise, self-host and share copies are allowed, commercial use included; give credit; a
derivative carries the same licence; offering it to other companies as a hosted service needs
Bodhan AI's written approval. The app shows the credit line in the model chooser.

## Open decisions

- Where hubs fetch the files from automatically (a company-controlled download place), so that no
  one has to copy them onto the hub by hand. PCs already fetch from the hub by themselves.
- A trial with recordings of real meetings, above all mostly-English speech with Hindi or Tamil
  phrases, before relying on Detect.
