// The speech models this app can run on the PC (ONNX, through transformers.js on the native ONNX
// runtime, in a process of their own). Speeds are measured on an office PC's CPU: how long the
// model takes per second of speech. One ships with the app; the others download once from Hugging
// Face into this PC's app data, and nothing said ever leaves the PC to be written down. Indic
// Transcribe Flex is the exception in where it comes from: the office's hub holds its files and
// each PC takes them over the office network (see docs/SPEECH-FLEX.md).

export interface SpeechModel {
  id: string;
  name: string;
  /** The Hugging Face repository and the weights used. */
  repo: string;
  dtype: string;
  /** Download size (MB). */
  sizeMb: number;
  languages: string;
  /** Seconds of work per second of speech on an office PC's CPU (lower is faster). */
  rtf: number;
  /** One line for the chooser. */
  blurb: string;
  /** Shown first, as the three to choose from. */
  featured?: boolean;
  recommended?: boolean;
  /** Ships with the app: ready without a download. */
  bundled?: boolean;
  /** Takes a language hint (multilingual models). */
  multilingual?: boolean;
  /** Generation needs a token budget (encoder–decoder models that stop early otherwise). */
  budget?: boolean;
  /** Runs on its own loop (main/speech-flex.ts), not through transformers.js. */
  engine?: 'flex' | 'nano';
  /** Its files come from the office's hub, not from Hugging Face. */
  fromHub?: boolean;
  /** Who made it, where the licence asks for the credit to be shown. */
  credit?: string;
}

/** The hub's address for a model's files: its list (names, sizes, checksums) and each file. */
export const hubModelPath = (id: string, file = 'manifest.json') => `/speech-models/${id}/${file}`;

export const SPEECH_MODELS: SpeechModel[] = [
  { id: 'moonshine-base', name: 'Moonshine Base', repo: 'onnx-community/moonshine-base-ONNX', dtype: 'q8', sizeMb: 67, languages: 'English', rtf: 0.11,
    blurb: 'Writes while you talk, so the text is ready when you stop', featured: true, bundled: true },
  { id: 'cohere-nano', name: 'Cohere Transcribe 2 Nano', repo: 'dexterity/cohere-transcribe-2-nano-int8', dtype: 'int8', sizeMb: 645, languages: 'English and 13 other languages', rtf: 0.2,
    blurb: 'The fewest wrong words in Indian English, and quiet in background noise. Hindi comes out roughly, in English letters', featured: true, recommended: true, multilingual: true, engine: 'nano', fromHub: true,
    credit: 'Cohere Transcribe 2 Nano by Cohere and Cohere Labs (Apache 2.0)' },
  { id: 'cohere-transcribe', name: 'Cohere Transcribe', repo: 'onnx-community/cohere-transcribe-03-2026-ONNX', dtype: 'q4', sizeMb: 2130, languages: '14 languages', rtf: 0.43,
    blurb: 'The fewest wrong words, in 14 languages. A big download', featured: true, multilingual: true, budget: true },
  { id: 'indic-flex', name: 'Indic Transcribe Flex', repo: 'dexterity/indic-transcribe-flex-int8', dtype: 'int8', sizeMb: 1230, languages: 'English, Hindi, Tamil and other Indian languages', rtf: 0.38,
    blurb: 'Indian English, Hindi and Tamil, with English words kept in English inside a sentence', featured: true, multilingual: true, engine: 'flex', fromHub: true,
    credit: 'Built with Indic-Transcribe-Flex from Bodhan AI / AI4Bharat (Indic Open Model License), on NVIDIA Canary 1B v2 (CC BY 4.0)' },
  { id: 'whisper-large-v3-turbo', name: 'Whisper large-v3-turbo', repo: 'onnx-community/whisper-large-v3-turbo', dtype: 'q4', sizeMb: 762, languages: '99 languages', rtf: 0.89,
    blurb: 'Almost any language, Hindi included. Slower on an older PC', featured: true, multilingual: true },
  { id: 'whisper-small', name: 'Whisper Small', repo: 'onnx-community/whisper-small', dtype: 'q8', sizeMb: 252, languages: '99 languages', rtf: 0.3,
    blurb: 'Many languages at a moderate size', multilingual: true },
  { id: 'whisper-base-en', name: 'Whisper Base (English)', repo: 'onnx-community/whisper-base.en', dtype: 'q8', sizeMb: 80, languages: 'English', rtf: 0.15,
    blurb: 'Light and steady, English only' },
  { id: 'moonshine-tiny', name: 'Moonshine Tiny', repo: 'onnx-community/moonshine-tiny-ONNX', dtype: 'q8', sizeMb: 32, languages: 'English', rtf: 0.07,
    blurb: 'The smallest and fastest; more wrong words. For a slow PC' },
];

export const DEFAULT_SPEECH_MODEL = 'moonshine-base';
/** The model a PC takes from the office's hub by itself and then uses, unless its person chose one. */
export const HUB_SPEECH_MODEL = 'cohere-nano';
export const speechModel = (id: string | null | undefined): SpeechModel => SPEECH_MODELS.find((m) => m.id === id) ?? SPEECH_MODELS[0];

/** "No wait", "Under 1 s", "About 2 s": how long after a typical eight-second sentence its words appear. */
export function waitLabel(rtf: number): string {
  const s = rtf * 8;
  if (s < 1) return 'No wait';
  if (s < 2) return 'Under 2 s';
  return `About ${Math.round(s)} s`;
}

export const sizeLabel = (mb: number): string => (mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${mb} MB`);

export interface SpeechState {
  /** The model in use. */
  model: string;
  installed: string[];
  /** A download running: which model, and how far. */
  downloading: { id: string; received: number; total: number } | null;
  /** The model is loaded and writes. */
  ready: boolean;
  /** It is being loaded now (a model loads when first needed). */
  loading?: boolean;
  error: string | null;
  /** The person's own words for the models (names, terms), besides the office's list. */
  vocabulary: string[];
  /** Language hint for multilingual models ('' = detect). */
  language: string;
}
