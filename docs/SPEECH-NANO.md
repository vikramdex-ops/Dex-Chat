# Cohere Transcribe 2 Nano in Dexterity Connect

The speech model each PC takes from the office's hub by itself and then uses, unless its person
chose a model. It writes Indian English more accurately than the earlier models, invents nothing
in office noise, and is three times faster than Indic Transcribe Flex in half the memory. Hindi
comes out in English letters, roughly spelt ("Pump skid ko pipe rack ke pass shift karna hai"); Tamil is not one
of its languages. Moonshine Base still ships with the app and is used until Nano arrives, or on a
PC away from the office network.

Cohere Transcribe 2 Nano by Cohere and Cohere Labs, Apache 2.0.

## What it is

- Source: `CohereLabs/cohere-transcribe-2.0-nano` on Hugging Face (450 million parameters,
  0.91 GB, PyTorch, no sign-in), released December 2026. Languages: English, French, German,
  Italian, Spanish, Portuguese, Greek, Dutch, Polish, Chinese, Japanese, Korean, Vietnamese, Arabic.
- Our copy: three ONNX graphs made from the official weights (encoder, cross-attention cache,
  decoder with its own cache), quantised to 8 bits with one scale per output channel. 644 MB in
  six files. It runs on `onnxruntime-node`, the runtime the app already ships.
- Engine: the same loop as Indic Transcribe Flex, `apps/desktop/src/main/speech-flex.ts`, with
  `engine: 'nano'`: Cohere's six-piece prompt, audio padded with quiet instead of mirrored, a
  4-layer decoder. The features match Cohere's own to four decimal places (checked on a clip).
- Language: Detect writes everything as English, and so does Hindi or Tamil as the setting. Another
  of its 14 languages can be set in the speech settings. The model is not left to choose: see
  "Hindi on Detect" below.

## How a PC gets it

1. The six files sit in `<hub data folder>/speech-models/cohere-nano/`: `encoder.onnx`,
   `cross_kv.onnx`, `decoder_kv.onnx`, `vocab.json`, `LICENSE.md`, `NOTICE.md`. The hub lists them
   with their SHA-512 at `/speech-models/cohere-nano/manifest.json`; no restart is needed.
2. On each PC, nothing to do. A minute after the app connects to the hub on the office network
   it fetches the model in the background, checks every file against the hub's list, and starts
   using it.
   - Only PCs with about 6 GB of memory and 4 or more processor threads do this by themselves.
   - Someone who chose a speech model, or removed one, is left alone.
   - A PC that took Indic Transcribe Flex by itself (release 0.1.26121009) and whose person never
     chose a model moves to Nano, and Flex's 1.2 GB is removed from it.
   - Anyone can still choose it by hand: Settings, speech model, Cohere Transcribe 2 Nano.

## How it was built

`tools/speech-nano/export.py <official folder> <out>` makes the three graphs and checks them
against the original (same words on a real clip; encoder within 4e-6). Then
`tools/speech-nano/quantise.py <out> <package>` makes the 8-bit copy. Add `LICENSE.md` (the
Apache 2.0 terms) and `NOTICE.md` from `tools/speech-nano`.

8-bit choices, measured on 26 English clips (Indian English lectures and piping sentences):

| Copy | Indian English | Piping sentences | Piping terms |
|---|---|---|---|
| Full precision | 11.2% | 6.4% | 20 of 22 |
| 8 bits, one scale per matrix | 11.2% | 8.5% | 18 of 22 |
| 8 bits, feed-forward output layers kept full | 11.2% | 7.8% | 18 of 22 |
| 8 bits, decoder kept full | 12.1% | 7.8% | 18 of 22 |
| **8 bits, one scale per output channel (shipped)** | **11.2%** | **7.8%** | **19 of 22** |

The shipped copy differed from full precision by one word on those clips ("pipe rock").

## Results

The app's own engine on the same 82 clips as Flex (i7-6700, word error rate, lower is better):

| Test | Nano (ours) | Indic Flex | Moonshine Base |
|---|---|---|---|
| Indian English, lectures (NPTEL) | 12.1% | 12.1% | 34.4% |
| Piping sentences, English | 7.1% | 9.2% | 7.8% |
| Piping terms, English sentences | 19 of 22 | 19 of 22 | 20 of 22 |
| Piping terms, Hindi sentences | 8 of 11 | 7 of 11 | 3 of 11 |
| Office noise, invented words per minute | 0 | 3 | 0 |
| Hindi | English letters, rough (as English; see below) | Hindi script, 21% | not usable |
| Tamil | not usable | Tamil script, 29% | not usable |
| Download | 644 MB | 1.23 GB | 67 MB |
| Memory while writing | 0.81 GB | 1.6 GB | 0.64 GB |
| Work per second of speech | 0.11 | 0.37 | 0.09 |

Through Python with the same files Indian English was 11.2%; the app's Node runtime differs in a
few capital letters and one split word ("S i" / "SI"). The audio features are identical.

## Hindi on Detect

Up to release 0.1.26121120 Detect let the model choose the language of each stretch. Hindi is not
one of its languages, and it often took Hindi for Japanese or Chinese and wrote it in their letters.
The first benchmark had this (4 of 10 Hindi recordings) and this page wrongly called the Hindi
readable. Clips written in a wrong script, the app's own engine, the shipped 8-bit copy:

| Clips | Model chooses | Written as English |
|---|---|---|
| Hindi recordings (FLEURS) | 13 of 40 | 1 of 40 |
| Hindi-English lectures (MUCS) | 2 of 10 | 0 of 10 |
| Piping sentences, Hindi-English (synthetic) | 1 of 8 | 0 of 8 |
| Indian English, word error rate | 12.1% | 12.1% |
| Piping sentences in English, word error rate | 7.1% | 7.1% |

Full precision does it too, so it is the model and not our 8-bit copy. Written as English, Hindi is
a rough spelling by ear, and some of it is wrong words. Indic Transcribe Flex is the model for Hindi.

## Limits, stated plainly

- **No real office voices were tested.** The piping clips are synthetic speech.
- **Tamil is lost.** A Tamil phrase comes out as garbled English letters, and Tamil speech can
  make it repeat itself until the length limit stops it.
- **Hindi is written in English letters,** not in Hindi script. Anyone who needs Hindi or Tamil
  script chooses Indic Transcribe Flex.
- **Speed was measured on one PC.** At 0.11 it is close to Moonshine's 0.09.
- **The sureness check does not drop lines for this model**, as for Flex: the bar was measured
  for Moonshine only.

## Licence

Apache 2.0 (full text ships with the model as `LICENSE.md`): use, change, share and use
commercially, with the licence and a notice of changes kept. The app shows the credit in the
model chooser.
