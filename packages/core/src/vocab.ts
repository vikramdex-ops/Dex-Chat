// Vocabulary help: speech models write names they do not know the way they sound ("Mira" for
// Meera, "dexter iti" for Dexterity). After a model writes a stretch of speech, words that sound
// like a term on the office's or the person's list are written the list's way. Only close matches
// are changed (same sound, at most one or two letters apart), and common words never are.

/** A rough sound key: letters that sound alike written one way, repeats and inner vowels dropped. */
export function soundKey(word: string): string {
  let w = word.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');
  if (!w) return '';
  w = w.replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/q/g, 'k').replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k').replace(/z/g, 's').replace(/x/g, 'ks')
    .replace(/[wb]/g, 'v').replace(/th/g, 't').replace(/dh/g, 'd').replace(/bh/g, 'b').replace(/kh/g, 'k').replace(/gh/g, 'g').replace(/sh/g, 's').replace(/(\p{L})h/gu, '$1')
    .replace(/ee|ea|ie|ei|y/g, 'i').replace(/oo|ou/g, 'u').replace(/(.)\1+/g, '$1');
  return w[0] + w.slice(1).replace(/[aeiou]/g, '');
}

function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

const COMMON = new Set(`the and for are but not you all any can had her was one our out day get has him his how man new now old see two way who boy did its let put say she too use this that with have from they will would there their what about which when make like time just know take people into year your good some could them other than then look only come over think also back after work first well even want because these give most very more need line pipe mean main sure here make made said send sent check right left near note view open plan room team rate`.split(/\s+/));

export interface Vocab { terms: string[]; index: Map<string, string[]> }

/** Prepare a list (one term per line; blanks and duplicates dropped) for correcting. */
export function prepareVocab(list: readonly string[]): Vocab {
  const terms = [...new Set(list.map((t) => t.replace(/\s+/g, ' ').trim()).filter((t) => t.length >= 2 && t.length <= 60))].slice(0, 2000);
  const index = new Map<string, string[]>();
  for (const t of terms) {
    const k = soundKey(t);
    if (k) index.set(k, [...(index.get(k) ?? []), t]);
  }
  return { terms, index };
}

/** Write terms from the list the list's way: "mira will check" → "Meera will check". */
export function applyVocab(text: string, v: Vocab): string {
  if (!v.terms.length || !text) return text;
  const tokens = text.split(/(\s+)/);
  const wordAt: number[] = [];
  tokens.forEach((t, i) => { if (t.trim()) wordAt.push(i); });
  for (let wi = 0; wi < wordAt.length; wi++) {
    // two-word stretches first ("dexter iti" → "Dexterity", "pune office" → "Pune Office")
    for (const span of [3, 2, 1]) {
      if (wi + span > wordAt.length) continue;
      const idx = wordAt.slice(wi, wi + span);
      const piece = idx.map((i) => tokens[i]).join(' ');
      const lead = /^[^\p{L}\p{N}]*/u.exec(piece)![0];
      const trail = /[^\p{L}\p{N}]*$/u.exec(piece)![0];
      const core = piece.slice(lead.length, piece.length - trail.length);
      if (core.length < 3) continue;
      const hit = match(core, v, span);
      if (!hit) continue;
      tokens[idx[0]] = lead + hit + trail;
      for (const i of idx.slice(1)) tokens[i] = '';
      // drop the spaces between the joined words
      for (let i = idx[0] + 1; i <= idx[idx.length - 1]; i++) if (!tokens[i].trim()) tokens[i] = '';
      wi += span - 1;
      break;
    }
  }
  return tokens.join('').replace(/\s{2,}/g, ' ');
}

function match(core: string, v: Vocab, span: number): string | null {
  const lower = core.toLowerCase();
  for (const t of v.terms) if (t.toLowerCase() === lower) return t === core ? null : t;
  if (span === 1 && COMMON.has(lower)) return null;
  const squeezed = lower.replace(/\s+/g, '');
  const cands = v.index.get(soundKey(core)) ?? [];
  let best: string | null = null, bd = 9;
  for (const t of cands) {
    const tl = t.toLowerCase().replace(/\s+/g, '');
    if (tl.length < 4) continue;
    if (span > 1 && !t.includes(' ') && squeezed.length < tl.length - 1) continue;
    const d = distance(squeezed, tl);
    // the same sound: a letter or two apart is close enough
    const limit = tl.length >= 4 ? 2 : 0;
    if (d <= limit && d < bd && tl[0] === squeezed[0] || (d <= limit && d < bd && span > 1)) { bd = d; best = t; }
  }
  if (best) return best;
  // a near spelling with the same first letter, even when it sounds a little different
  if (span === 1 && lower.length >= 5) {
    for (const t of v.terms) {
      const tl = t.toLowerCase();
      if (t.includes(' ') || tl.length < 6 || tl[0] !== lower[0]) continue;
      if (distance(lower, tl) === 1) return t;
    }
  }
  return null;
}
