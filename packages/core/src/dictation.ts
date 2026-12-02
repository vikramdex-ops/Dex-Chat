// Dictation clean-up, ported from Hex (https://github.com/anomalyco/hex, src/dictation/
// spoken_formatting.rs and filler_words.rs). Copyright (c) 2026 Christopher Langton, MIT licence:
// the full text is in THIRD-PARTY-NOTICES.md.
//
// Spoken formatting: "new line", "line break", "new paragraph", "open quote" / "close quote", and
// "quote" … "unquote" around words become line breaks and quotation marks (English and Spanish).
// Whole words only, any case, Spanish accents ignored; the commas and full stops a speech model
// puts around a command go with it. Filler words: the English hesitations a model writes down
// ("um", "umm", "uh", "uhh", "erm", "er", "ah") leave, with the comma or ellipsis that came with
// them; a filler that began a sentence hands its capital to the next word.

type Command = { kind: 'break'; text: string } | { kind: 'open' } | { kind: 'close' };
const COMMANDS: Array<[string[], Command]> = [
  [['new', 'paragraph'], { kind: 'break', text: '\n\n' }],
  [['new', 'line'], { kind: 'break', text: '\n' }],
  [['line', 'break'], { kind: 'break', text: '\n' }],
  [['open', 'quote'], { kind: 'open' }],
  [['close', 'quote'], { kind: 'close' }],
  [['nuevo', 'parrafo'], { kind: 'break', text: '\n\n' }],
  [['nueva', 'linea'], { kind: 'break', text: '\n' }],
  [['salto', 'de', 'linea'], { kind: 'break', text: '\n' }],
  [['abrir', 'comillas'], { kind: 'open' }],
  [['abre', 'comillas'], { kind: 'open' }],
  [['cerrar', 'comillas'], { kind: 'close' }],
  [['cierra', 'comillas'], { kind: 'close' }],
];

const fold = (c: string): string => ({ á: 'a', é: 'e', í: 'i', ó: 'o', ú: 'u', ü: 'u' } as Record<string, string>)[c.toLowerCase()] ?? c.toLowerCase();
const alnum = (c: string | undefined): boolean => !!c && /[\p{L}\p{N}]/u.test(c);
const space = (c: string | undefined): boolean => !!c && /\s/.test(c) && c !== '\n';

function wordAt(ch: string[], start: number, word: string): number | null {
  let p = start;
  for (const e of word) { if (ch[p] === undefined || fold(ch[p]) !== e) return null; p++; }
  return alnum(ch[p]) ? null : p;
}

function commandAt(ch: string[], start: number): [Command, number] | null {
  for (const [words, cmd] of COMMANDS) {
    let p = start;
    let ok = true;
    for (let i = 0; i < words.length && ok; i++) {
      if (i > 0) { let n = 0; while (space(ch[p + n]) || ch[p + n] === '\n') n++; if (!n) { ok = false; break; } p += n; }
      for (const e of words[i]) { if (ch[p] === undefined || fold(ch[p]) !== e) { ok = false; break; } p++; }
    }
    if (ok && !alnum(ch[p])) return [cmd, p];
  }
  return null;
}

/** "quote unquote experts" is a figure of speech: an "unquote" closes only when words come between. */
function unquoteAfter(ch: string[], from: number): number | null {
  let between = false;
  for (let i = from; i < ch.length; i++) {
    const start = i === 0 || !alnum(ch[i - 1]);
    if (start && wordAt(ch, i, 'unquote') !== null) return between ? i : null;
    between ||= alnum(ch[i]);
  }
  return null;
}

function trimEnd(out: string[], also: string[]): void { while (out.length && (space(out[out.length - 1]) || also.includes(out[out.length - 1]))) out.pop(); }
function skip(ch: string[], i: number, also: string[]): number { while (ch[i] !== undefined && (space(ch[i]) || also.includes(ch[i]))) i++; return i; }

function emit(out: string[], cmd: Command, ch: string[], end: number): number {
  if (cmd.kind === 'break') { trimEnd(out, [',', ';']); out.push(...cmd.text); return skip(ch, end, [',', '.', ';', ':']); }
  if (cmd.kind === 'open') {
    trimEnd(out, []);
    const last = out[out.length - 1];
    if (last !== undefined && !['\n', '(', '[', '"'].includes(last)) out.push(' ');
    out.push('"');
    return skip(ch, end, [',', '.']);
  }
  trimEnd(out, [',']);
  out.push('"');
  const next = skip(ch, end, []);
  if (alnum(ch[next])) out.push(' ');
  return next;
}

/** The text with its spoken formatting phrases turned into line breaks and quotation marks. */
export function spokenFormatting(text: string): string {
  const ch = [...text];
  const out: string[] = [];
  let pendingUnquote: number | null = null;
  let i = 0;
  while (i < ch.length) {
    const start = i === 0 || !alnum(ch[i - 1]);
    if (pendingUnquote === i) { pendingUnquote = null; i = emit(out, { kind: 'close' }, ch, i + 'unquote'.length); continue; }
    const c = start ? commandAt(ch, i) : null;
    if (c) { i = emit(out, c[0], ch, c[1]); continue; }
    if (start && pendingUnquote === null) {
      const end = wordAt(ch, i, 'quote');
      const close = end !== null ? unquoteAfter(ch, end) : null;
      if (end !== null && close !== null) { pendingUnquote = close; i = emit(out, { kind: 'open' }, ch, end); continue; }
    }
    out.push(ch[i]);
    i++;
  }
  return out.join('');
}

const FILLERS = ['um', 'umm', 'uh', 'uhh', 'erm', 'er', 'ah'];
const joins = (c: string | undefined) => !!c && (alnum(c) || c === '-' || c === "'" || c === '’');
const sentenceStart = (out: string[]) => { for (let k = out.length - 1; k >= 0; k--) { if (space(out[k])) continue; return ['.', '!', '?', '\n'].includes(out[k]); } return true; };

/** English text without its filler words (other languages keep theirs: "er" and "um" are words there). */
export function removeFillers(text: string): string {
  const ch = [...text];
  const out: string[] = [];
  let removed = false, capitalize = false, i = 0;
  const fillerAt = (s: number): number | null => {
    if (s > 0 && joins(ch[s - 1])) return null;
    for (const w of FILLERS) {
      const cand = ch.slice(s, s + w.length);
      if (cand.length !== w.length || !cand.every((c, n) => c === w[n] || (n === 0 && c === w[n].toUpperCase()))) continue;
      if (!joins(ch[s + w.length])) return s + w.length;
    }
    return null;
  };
  while (i < ch.length) {
    const end = fillerAt(i);
    if (end !== null) {
      trimEnd(out, []);
      if (!removed) capitalize = ch[i] === ch[i].toUpperCase() && sentenceStart(out);
      let j = end; while (space(ch[j])) j++;
      if (ch[j] === ',' || ch[j] === '…') j++; else if (ch[j] === '.' && ch[j + 1] === '.' && ch[j + 2] === '.') j += 3;
      while (space(ch[j])) j++;
      i = j; removed = true; continue;
    }
    const c = ch[i++];
    if (removed) {
      if (space(c)) continue;
      if (c === '\n') { removed = false; capitalize = false; out.push(c); continue; }
      if (['.', '!', '?', ','].includes(c) && sentenceStart(out)) continue;
      removed = false;
      const closing = ['.', ',', ';', ':', '!', '?', ')', ']', '}', '”', '’', '…'].includes(c) || (c === '"' && !alnum(ch[i]));
      if (closing) { trimEnd(out, [',']); capitalize = false; }
      else {
        const last = out[out.length - 1];
        if (last !== undefined && !space(last) && last !== '\n' && !['(', '[', '"', '“'].includes(last)) out.push(' ');
        if (capitalize) { capitalize = false; out.push(c.toUpperCase()); continue; }
      }
    }
    out.push(c);
  }
  if (removed) trimEnd(out, [',']);
  return out.join('');
}
