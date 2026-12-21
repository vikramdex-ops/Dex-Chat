// Minutes of a meeting, written from what was said (the transcript) and typed (the meeting chat),
// with its agenda and register. No language model: every line of the minutes is one or two things
// people actually said, cleaned of fillers and false starts, chosen by how central it is to the
// discussion (TextRank over TF-IDF) and how much it carries (decisions, work, numbers, concerns),
// grouped by topic (the agenda when there is one, else where the talk changes subject), and
// reworded the way minutes are written ("Ravi will send…", "Meera raised a concern that…",
// "It was agreed to…"). Each point keeps the moment it was said, so the recap can show the words.
import { actionTrigger } from './meet-threads.ts';
import type { NibPerson } from './nib.ts';
import { SUGGEST_MIN, spokenAction } from './transcript.ts';

export interface MinutesLine { userId: string; name: string; at: number; text: string; /** Typed in the meeting chat rather than said. */ typed?: boolean }
export interface MinutesInput {
  title: string;
  startedAt: number;
  endedAt: number;
  lines: MinutesLine[];
  agenda?: Array<{ text: string }>;
  /** Colleagues and guests, to recognise names. */
  people?: NibPerson[];
  /** Action points already logged in the register. */
  logged?: Array<{ ref: string; text: string; owner: string; due: string | null; done: boolean }>;
  /** YYYY-MM-DD of the meeting. */
  today: string;
}
export interface MinutesPoint {
  text: string; at: number; by: string;
  /** Decisions: approved or turned down, and who proposed and approved it (AI minutes). */
  status?: 'approved' | 'rejected' | 'deferred';
  proposedBy?: string | null;
  approvedBy?: string | null;
  /** AI minutes: linked to another line than the model cited ("line"), or no line says it and a person should check ("unsure"). */
  check?: 'line' | 'unsure';
}
export interface MinutesTopic { title: string; from: number; to: number; speakers: string[]; points: MinutesPoint[] }
export interface MinutesAction { task: string; owner: string | null; due: string | null; at: number; by: string; /** Already in the register (its AP ref). */ logged: string | null; done: boolean; check?: 'line' | 'unsure' }
export interface Minutes {
  /** An opening line and the meeting's main points. */
  overview: string;
  summary: MinutesPoint[];
  topics: MinutesTopic[];
  decisions: MinutesPoint[];
  actions: MinutesAction[];
  questions: MinutesPoint[];
  speakers: Array<{ name: string; words: number; share: number }>;
  /** Nothing was said or typed that minutes could be written from. */
  empty: boolean;
  /** Written by the office's language model (and checked against the transcript), not by the rules. */
  ai?: { model: string; at: number; checked: number; dropped: number; /** Kept marked "please check": no line says them. */ unsure?: number };
}

// ---------------------------------------------------------------- words
const STOP = new Set(`a about above after again against all also am an and any are aren't as at be because been before being below between both but by can can't cannot could couldn't did didn't do does doesn't doing don't down during each few for from further get got gonna had hadn't has hasn't have haven't having he he'd he'll he's her here here's hers herself him himself his how how's i i'd i'll i'm i've if in into is isn't it it's its itself just let's like me more most mustn't my myself no nor not now of off ok okay on once only or other ought our ours ourselves out over own really right same say said see shan't she she'd she'll she's should shouldn't so some such than that that's the their theirs them themselves then there there's these they they'd they'll they're they've thing things think this those through to too under until up us very want was wasn't we we'd we'll we're we've well were weren't what what's when when's where where's which while who who's whom why why's will with won't would wouldn't yeah yes yep you you'd you'll you're you've your yours yourself yourselves actually basically just maybe also one two going go know mean need needs sure fine good great thanks thank please let lets kind sort lot bit much many way also even still already`.split(/\s+/));

/** Lower-case words, with a light stem so "drawings", "drawing" and "drawn" meet. */
export function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}/'.-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu) ?? []).map((w) => w.replace(/'s$/, ''));
}
const stem = (w: string): string => (/\d/.test(w) || w.length < 5 ? w : w.replace(/(?:ings?|edly|ed|es|s|ly)$/, '')) || w;
const content = (text: string): string[] => words(text).filter((w) => !STOP.has(w) && (w.length > 2 || /\d/.test(w))).map(stem);

// ---------------------------------------------------------------- cleaning speech
const FILLERS: Array<[RegExp, string]> = [
  [/\b(?:u+m+|u+h+|e+r+m+|e+h+|h+m+|a+h+|mm+|uh-huh|mm-hmm|hmm+)\b[,.]?\s*/gi, ''],
  [/(^|[,.;]\s*)(?:you know|i mean|you see|like i said|as i said|kind of|sort of|basically|actually|literally|honestly|so to say)\s*,?\s*/gi, '$1'],
  [/,\s*(?:you know|i mean|like|right|okay|ok|na|no)\s*,/gi, ','],
  [/\s+(?:you know|right|okay|ok|na)\s*([?.!])$/gi, '$1'],
  [/,?\s+(?:you know|right|okay|ok|na)$/gi, ''],
];
const LEAD = /^(?:(?:so|and|but|okay|ok|right|well|now|also|yeah|yes|sure|fine|great|perfect|absolutely|definitely|certainly|exactly|of course|see|look|listen|alright|all right|anyway|then|hey|ah|oh)\b\s*,?\s*)+/i;

/** Speech as minutes would quote it: fillers, stutters and repeated words gone; capitalised and closed. */
export function cleanSpeech(raw: string): string {
  let s = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  for (const [re, to] of FILLERS) s = s.replace(re, to);
  // "we- we", "the the", "I I think"
  s = s.replace(/\b([\p{L}']+)-\s+(?=\1\b)/giu, '');
  for (let i = 0; i < 3; i++) s = s.replace(/\b([\p{L}\p{N}']+)(?:[\s,]+\1\b)+/giu, '$1');
  s = s.replace(/\s+([,.;:?!])/g, '$1').replace(/([,;:])(?=[^\s\d])/g, '$1 ').replace(/,\s*([.?!])/g, '$1').replace(/^[,;:.\s-]+/, '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  s = s[0].toLocaleUpperCase() + s.slice(1);
  if (!/[.?!]$/.test(s)) s += '.';
  return s;
}

/** Split a stretch of speech into sentences. */
export function sentences(text: string): string[] {
  return text.split(/(?<=[.?!])\s+(?=["'(\p{Lu}\p{N}])/u).map((s) => s.trim()).filter(Boolean);
}

const SMALLTALK = /^(?:hi|hello|hey|good (?:morning|afternoon|evening)|morning|thanks?|thank you(?: (?:all|everyone|so much))?|bye|see you|okay|ok|yes|yeah|yep|yup|no|nope|right|sure|alright|cool|great|perfect|fine|got it|i see|correct|exactly|true|done|noted|mm|welcome)\b[\s\p{L},']{0,24}[.!?]$/iu;
const META = /\b(?:can you (?:all )?hear me|am i audible|you(?:'re| are) (?:on )?mute|unmute|you(?:'re| are) breaking|network|connection|bandwidth|echo|can (?:you|everyone) see my screen|is my screen visible|(?:share|sharing) (?:my|your|the) screen|let me share|next slide|previous slide|one (?:minute|second|sec)|give me a (?:minute|second|sec)|let's wait|wait for (?:others|everyone)|shall we (?:start|begin)|let's (?:start|begin|get started)|joining|joined|dropped|reconnect|lagging|frozen|camera|video is off|background noise)\b/i;

// ---------------------------------------------------------------- what a sentence does
const DECISION = /\b(?:(?:we|they|everyone|all)(?: have| had)? (?:agreed|decided|finali[sz]ed|settled on|concluded|approved)|it(?:'s| is| was| has been) (?:agreed|decided|approved|finali[sz]ed|settled|confirmed) (?:that|to)|(?:we(?:'ll| will| are going to| are gonna)) go (?:ahead )?with|let(?:'s| us) go (?:ahead )?with|the decision is|decision[:,]|final(?:ly)?,? (?:we|it)|we (?:will|'ll) (?:stick|go) with|consensus is)/i;
const AGREE = /^(?:yes|yeah|yep|agreed|agree|sounds good|that works|works for me|fine with me|fine by me|ok(?:ay)?(?:,)? (?:let's|lets) do (?:that|it)|let's do (?:that|it)|makes sense|go ahead|sure|absolutely|definitely|correct|right|perfect|done|deal|i agree|we agree|no objection|no issues?|good idea)\b/i;
/** Steering the meeting, not proposing anything ("let's start with…", "let's move on"). */
const NAV = /\blet(?:'s| us) (?:start|begin|move|go (?:to|on|through|over)|take (?:up|a look)|look at|discuss|talk about|review|see|wait|continue|close|stop|end|wrap|come to|get (?:started|going))\b/i;
/** The chair moving to a subject, and its name. */
const TOPIC_CUE = /\b(?:let(?:'s| us) (?:start|begin) with|(?:next|then) (?:is|we have|item is|point is|up is|topic is|one is)|moving on to|move on to|coming to|now (?:let(?:'s| us) )?(?:talk about|discuss|look at|come to)|let(?:'s| us) (?:talk about|discuss|look at|take up|go to|move to|come to)|the (?:next|first|last) (?:item|point|topic) is)\s+(?:the\s+)?([\p{L}\p{N}][^.,?!;]{2,60}?)\s*(?:[.,?!;]|$)/iu;
const PROPOSAL = /\b(?:should we|shall we|can we|could we|why don't we|how about|what if we|let's|let us|i (?:suggest|propose|recommend)|my suggestion is|we (?:could|should|can) (?:just )?(?!not\b))/i;
const CONCERN = /\b(?:issue|problem|risk|concern|worried|worry|delay(?:ed)?|late|behind schedule|blocker|blocked|stuck|clash(?:es)? (?:with|found|in)|conflict|mismatch|missing|wrong|error|fail(?:ed|ing|ure)?|not (?:matching|available|received|clear|possible)|can't|cannot|unable)\b/i;
const CONFIRM = /\b(?:confirmed|i confirm|confirm(?:s|ed)? that|it(?:'s| is) (?:done|ready|complete|completed|finished|approved)|already (?:sent|done|shared|submitted|issued|completed|updated)|have (?:sent|shared|submitted|issued|completed|updated|checked|received)|has been (?:sent|shared|submitted|issued|completed|updated|checked|received|approved))\b/i;
const SUGGEST = /\b(?:should|could|might|maybe|perhaps|i (?:suggest|propose|recommend|think we)|better (?:to|if)|how about|what if|why don't we)\b/i;
const IMPORTANT = /\b(?:important|critical|urgent|priority|deadline|due|client|approval|approve|cost|budget|schedule|milestone|deliverable|submission|revision|rev|issue|scope|target|requirement|spec(?:ification)?|standard|code|safety|quality)\b/i;
const NUMBERS = /\d|\b(?:mm|cm|inch|inches|kg|tonnes?|bar|psi|kpa|mpa|°c|deg|nb|dn|sch(?:edule)?|rev|line|iso|ga|p&id|mto|bom)\b/i;
const QUESTION_START = /^(?:what|why|how|when|where|who|whom|which|whose|is|are|was|were|do|does|did|can|could|will|would|should|shall|may|might|have|has|had|any(?:one|body)?)\b/i;

const isQuestion = (s: string) => /\?$/.test(s) || (QUESTION_START.test(s) && s.split(/\s+/).length <= 18 && !/\.$/.test(s));

// ---------------------------------------------------------------- rewording as minutes
const PRONOUNS: Array<[RegExp, string]> = [
  [/\bI'm\b/g, 'they are'], [/\bI am\b/g, 'they are'], [/\bI was\b/g, 'they were'], [/\bI've\b/g, 'they have'], [/\bI'll\b/g, 'they will'], [/\bI'd\b/g, 'they would'],
  [/\bI\b/g, 'they'], [/\bmyself\b/gi, 'themselves'], [/\bmine\b/gi, 'theirs'], [/\bmy\b/gi, 'their'], [/\bme\b/gi, 'them'],
  [/\bwe're\b/gi, 'the team are'], [/\bwe've\b/gi, 'the team have'], [/\bwe'll\b/gi, 'the team will'], [/\bwe'd\b/gi, 'the team would'], [/\bwe\b/gi, 'the team'],
  [/\bourselves\b/gi, 'the team'], [/\bours\b/gi, "the team's"], [/\bour\b/gi, "the team's"], [/\bus\b/g, 'the team'],
  [/\blet's\b/gi, 'to'],
];

function lowerFirst(s: string, keep: Set<string>): string {
  const m = /^([\p{L}][\p{L}'-]*)/u.exec(s);
  if (!m) return s;
  const w = m[1];
  if (w === 'I' || w.length > 1 && w === w.toUpperCase() || keep.has(w.toLowerCase()) || /[\p{Lu}]/u.test(w.slice(1))) return s;
  return w[0].toLowerCase() + s.slice(1);
}
const stripEnd = (s: string) => s.replace(/[.?!]+$/, '');
const sentenceCase = (s: string) => (s ? s[0].toLocaleUpperCase() + s.slice(1) : s).replace(/[,;:\s]+$/, '').replace(/([^.?!"])$/, '$1.').replace(/ :/g, ':');

/** Reported speech: "I'll send it by Friday" said by Ravi → "Ravi will send it by Friday." */
export function reword(text: string, speaker: string, keep: Set<string> = new Set()): string {
  const first = shortName(speaker);
  // "Yes, that works, the clash check was clean there": agreement, and why
  const agreed = /^(?:yes|yeah|yep|agreed|i agree|sure|right|correct|exactly|absolutely|definitely|okay|ok)\b[,.!]?\s*(?:(?:that|this|it) (?:works|makes sense|is fine|sounds good)|makes sense|sounds good|fine)?[,.!]?\s*(.*)$/i.exec(text.trim());
  if (agreed && agreed[1] && agreed[1].split(/\s+/).length >= 4 && AGREE.test(text.trim()) && !/^(?:I|I'll|I'm|I've|let me|we)\b/i.test(agreed[1])) {
    return sentenceCase(`${first} agreed, noting that ${lowerFirst(stripEnd(agreed[1]).replace(/^(?:and|because|since|as)\s+/i, ''), keep)}`).replace(/\bI\b/g, 'they');
  }
  let s = stripEnd(text.replace(LEAD, '').trim());
  if (!s) return '';
  // the speaker's own work
  let m = /^(?:I(?:'ll| will| shall)|I(?:'m| am) going to|I(?:'m| am) gonna|let me)\s+(.+)$/i.exec(s);
  if (m) return sentenceCase(`${first} will ${pron(m[1])}`);
  m = /^(?:I(?:'ve| have))\s+(.+)$/i.exec(s);
  if (m) return sentenceCase(`${first} has ${pron(m[1])}`);
  m = /^(?:I (?:think|feel|believe|guess|reckon)|in my (?:opinion|view)|personally|for me)(?: that)?,?\s+(.+)$/i.exec(s);
  if (m) return sentenceCase(`${first} felt that ${lowerFirst(pron(m[1]), keep)}`);
  m = /^(?:I(?:'d)? (?:suggest|propose|recommend)|my suggestion (?:is|would be))(?: that)?,?\s+(.+)$/i.exec(s);
  if (m) return sentenceCase(`${first} suggested ${/^(?:we|the team|you|they|it|this)\b/i.test(m[1]) ? 'that ' : ''}${lowerFirst(pron(m[1]), keep)}`);
  m = /^@?([\p{Lu}][\p{L}.'-]*(?:\s+[\p{Lu}][\p{L}.'-]*)?)\s*,\s*(?:can you|could you|would you|will you|please|pls|kindly)\s+(?:please\s+)?(.+)$/u.exec(s);
  if (m && !/^(?:so|and|but|okay|ok|right|well|yes|no|now|also|then)$/i.test(m[1])) return sentenceCase(`${first} asked ${m[1]} to ${pron(m[2]).replace(/bmyb/g, 'their')}`);
  m = /^(?:let(?:'s| us))\s+(.+)$/i.exec(s);
  if (m) return sentenceCase(DECISION.test(s) ? `It was agreed to ${pron(m[1])}` : `${first} proposed to ${pron(m[1])}`);
  if (isQuestion(text)) return sentenceCase(`${first} asked ${asked(s)}`);
  const body = lowerFirst(pron(s), keep);
  if (DECISION.test(s)) return sentenceCase(/^(?:the team|everyone|all)\b/i.test(body) ? body : `It was agreed that ${body.replace(/^(?:it(?:'s| is| was) (?:agreed|decided) (?:that )?|the decision is (?:that )?|decision[:,]\s*|agreed[:,]\s*)/i, '')}`);
  if (CONFIRM.test(s)) return sentenceCase(`${first} confirmed that ${body}`);
  if (CONCERN.test(s)) return sentenceCase(`${first} raised a concern that ${body}`);
  if (SUGGEST.test(s)) return sentenceCase(`${first} suggested that ${body}`);
  if (/\b(?:was|were|has|have|had|is|are) (?:\w+ed|done|sent|made|taken|given|shown|seen|written|drawn|built|run|begun)\b/i.test(s) || /\b(?:status|progress|update|currently|at the moment|so far)\b/i.test(s)) return sentenceCase(`${first} reported that ${body}`);
  return sentenceCase(`${first} noted that ${body}`);

  function pron(x: string): string { let out = x; for (const [re, to] of PRONOUNS) out = out.replace(re, to); return out.replace(/\bthe team (?:is)\b/g, 'the team are'); }
  function asked(q: string): string {
    const yes = /^(is|are|was|were|can|could|will|would|should|shall|may|might|has|have|had|do|does|did)\s+(we|you|they|i|it|this|that|he|she|there|the [\p{L}\p{N}\s-]{1,30}?|[\p{Lu}][\p{L}]+)\s+(.+)$/iu.exec(q);
    if (yes) {
      const aux = yes[1].toLowerCase();
      const subj = pron(yes[2]);
      const keepAux = /^(?:do|does|did)$/.test(aux) ? '' : `${aux === 'are' && /^the team$/i.test(subj) ? 'are' : aux} `;
      return `whether ${lowerFirst(subj, keep)} ${keepAux}${pron(yes[3])}`.replace(/\s+/g, ' ');
    }
    const wh = /^(who|what|which|when|where|why|how(?: much| many| long)?)\s+(is|are|was|were|will|would|can|could|should|shall)\s+(.+)$/i.exec(q);
    if (wh) {
      const w = wh[1].toLowerCase();
      const aux = wh[2].toLowerCase();
      // "who is going to…": the question word is the subject, the order stays
      if (/^(?:who|what|which)$/.test(w) && /^(?:going|gonna|\w+ing|\w+ed)\b/i.test(wh[3])) return `${w} ${aux} ${pron(wh[3])}`;
      if (/^(?:is|are|was|were)$/.test(aux)) return `${w} ${pron(wh[3])} ${aux}`;
      const subj = /^(we|you|they|i|it|he|she)\s+(.+)$/i.exec(wh[3]);
      if (subj) return `${w} ${pron(subj[1])} ${aux} ${pron(subj[2])}`;
    }
    return `: "${q.replace(/[?]*$/, '?')}"`;
  }
}

/** "Ravi" for Ravi Kumar; "Mr Rao" stays whole. */
export function shortName(name: string): string {
  const parts = name.trim().split(/\s+/);
  return /^(?:mr|mrs|ms|dr|shri|smt|er|prof)\.?$/i.test(parts[0] ?? '') ? parts.slice(0, 2).join(' ') : parts[0] || name;
}

// ---------------------------------------------------------------- ranking
type Vec = Map<string, number>;
const cosine = (a: Vec, b: Vec): number => {
  let dot = 0, na = 0, nb = 0;
  for (const [k, v] of a) { na += v * v; const w = b.get(k); if (w) dot += v * w; }
  for (const v of b.values()) nb += v * v;
  return dot && na && nb ? dot / Math.sqrt(na * nb) : 0;
};

/** PageRank over the sentence similarity graph. */
function textRank(vecs: Vec[]): number[] {
  const n = vecs.length;
  if (!n) return [];
  if (n > 1500) return vecs.map((v) => v.size);
  const w: number[][] = vecs.map(() => []);
  const out = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const s = cosine(vecs[i], vecs[j]);
    if (s < 0.05) continue;
    w[i][j] = s; w[j][i] = s; out[i] += s; out[j] += s;
  }
  let r = new Array<number>(n).fill(1 / n);
  for (let it = 0; it < 30; it++) {
    const next = new Array<number>(n).fill((1 - 0.85) / n);
    for (let i = 0; i < n; i++) {
      if (!out[i]) continue;
      for (const [j, s] of w[i].entries()) if (s) next[j] += 0.85 * r[i] * (s / out[i]);
    }
    r = next;
  }
  const max = Math.max(...r) || 1;
  return r.map((x) => x / max);
}

interface Sent { i: number; text: string; raw: string; by: string; userId: string; at: number; vec: Vec; toks: string[]; score: number; topic: number; question: boolean; typed: boolean }

/** Pick k by score, each new one unlike those already picked (maximal marginal relevance). */
function pick(list: Sent[], k: number, lambda = 0.72): Sent[] {
  const chosen: Sent[] = [];
  const pool = [...list];
  while (chosen.length < k && pool.length) {
    let best = -Infinity, bi = 0;
    for (let i = 0; i < pool.length; i++) {
      const sim = chosen.length ? Math.max(...chosen.map((c) => cosine(c.vec, pool[i].vec))) : 0;
      const v = lambda * pool[i].score - (1 - lambda) * sim;
      if (v > best) { best = v; bi = i; }
    }
    const [s] = pool.splice(bi, 1);
    if (chosen.some((c) => cosine(c.vec, s.vec) > 0.6)) continue;
    chosen.push(s);
  }
  return chosen;
}

// ---------------------------------------------------------------- topics
const WORK_VERB = /^(?:send|share|check|review|update|revise|prepare|draft|issue|submit|call|confirm|finali[sz]e|complete|finish|fix|raise|book|arrange|schedule|coordinate|verify|compile|collect|upload|circulate|forward|contact|reply|ask|get|give|provide|make|create|look|investigate|close|resolve|approve|sign|order|install|test|run|route|extract|plot|calculate|estimate|clarify|inform|tell|remind|discuss|present|change|add|remove|replace|move|deliver|start|go|talk|wait|use|need|have|think|said|says|told|come|came|done|doing|going)$/;
function keyphrase(group: Sent[], df: Map<string, number>, n: number, names: Set<string>): string {
  const grams = new Map<string, { n: number; show: string }>();
  for (const s of group) {
    const toks = s.text.replace(/[.,;:?!()"]/g, ' ').split(/\s+/).filter(Boolean);
    for (let len = 1; len <= 3; len++) for (let i = 0; i + len <= toks.length; i++) {
      const g = toks.slice(i, i + len);
      const lw = g.map((x) => x.toLowerCase());
      if (STOP.has(lw[0]) || STOP.has(lw[len - 1]) || WORK_VERB.test(lw[0]) || lw.some((x) => names.has(x)) || lw.some((x) => x.length < 2 && !/\d/.test(x))) continue;
      if (len === 1 && (lw[0].length < 4 && !/\d/.test(lw[0]) && g[0] !== g[0].toUpperCase())) continue;
      const key = lw.map(stem).join(' ');
      const cur = grams.get(key) ?? { n: 0, show: g.join(' ') };
      cur.n++;
      grams.set(key, cur);
    }
  }
  // a phrase of two or three words names a subject better than one word does ("cooling water header", not "inch")
  let best = '', bv = 0, bestLen = 0;
  for (const [key, g] of grams) {
    const parts = key.split(' ');
    const idf = parts.reduce((a, p) => a + Math.log((n + 1) / ((df.get(p) ?? 0) + 1)), 0) / parts.length;
    const v = g.n * idf * (1 + 0.6 * (parts.length - 1)) * (/\d/.test(g.show) ? 0.6 : /[A-Z]{2,}/.test(g.show) ? 1.2 : 1);
    const multi = parts.length > 1 ? 1 : 0;
    if (g.n >= 2 && (multi > bestLen || (multi === bestLen && v > bv))) { bv = v; best = g.show; bestLen = multi; }
  }
  if (!best) return '';
  return best.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
}

/** Where the talk changes subject: dips in the similarity of neighbouring windows (TextTiling), and long silences. */
function segment(sents: Sent[]): number[] {
  const n = sents.length;
  if (n < 14) return [0];
  const W = 4;
  const gaps: number[] = [];
  for (let i = 1; i < n; i++) {
    const left = new Map<string, number>(), right = new Map<string, number>();
    for (let j = Math.max(0, i - W); j < i; j++) for (const [k, v] of sents[j].vec) left.set(k, (left.get(k) ?? 0) + v);
    for (let j = i; j < Math.min(n, i + W); j++) for (const [k, v] of sents[j].vec) right.set(k, (right.get(k) ?? 0) + v);
    gaps.push(cosine(left, right));
  }
  const depth = gaps.map((g, i) => {
    let l = g, r = g;
    for (let j = i; j >= 0 && gaps[j] >= l; j--) l = gaps[j];
    for (let j = i; j < gaps.length && gaps[j] >= r; j++) r = gaps[j];
    return (l - g) + (r - g);
  });
  const mean = depth.reduce((a, b) => a + b, 0) / depth.length;
  const sd = Math.sqrt(depth.reduce((a, b) => a + (b - mean) ** 2, 0) / depth.length);
  const cut = mean + sd * 0.5;
  const starts = [0];
  const MIN = Math.max(6, Math.floor(n / 12));
  const order = depth.map((d, i) => ({ d: d + (sents[i + 1].at - sents[i].at > 120_000 ? 1 : 0), i: i + 1 })).filter((x) => x.d > cut).sort((a, b) => b.d - a.d);
  for (const { i } of order) {
    if (starts.length >= 8) break;
    if (starts.every((s) => Math.abs(s - i) >= MIN) && n - i >= MIN) starts.push(i);
  }
  return starts.sort((a, b) => a - b);
}

// ---------------------------------------------------------------- the minutes
export function writeMinutes(input: MinutesInput): Minutes {
  const people = input.people ?? [];
  const names = new Set(people.flatMap((p) => p.name.toLowerCase().split(/\s+/)).filter((w) => w.length > 1));
  const keep = new Set([...names]);
  const empty: Minutes = { overview: '', summary: [], topics: [], decisions: [], actions: [], questions: [], speakers: [], empty: true };
  // 1. clean and split; drop small talk and talk about the call itself
  const raw: Array<Omit<Sent, 'vec' | 'score' | 'topic' | 'i'>> = [];
  const byWords = new Map<string, number>();
  const lines = [...input.lines].sort((a, b) => a.at - b.at).slice(0, 6000);
  for (const l of lines) {
    const typed = !!l.typed;
    const cleaned = cleanSpeech(typed ? (actionTrigger(l.text) ?? l.text) : l.text);
    if (!cleaned) continue;
    byWords.set(l.name, (byWords.get(l.name) ?? 0) + words(cleaned).length);
    for (const s of sentences(cleaned)) raw.push({ text: s, raw: s, by: l.name, userId: l.userId, at: l.at, toks: content(s), question: isQuestion(s), typed });
  }
  const total = [...byWords.values()].reduce((a, b) => a + b, 0);
  const speakers = [...byWords.entries()].map(([name, w]) => ({ name, words: w, share: total ? Math.round((w / total) * 100) : 0 })).sort((a, b) => b.words - a.words);
  const kept = raw.filter((s) => !SMALLTALK.test(s.text) && !(META.test(s.text) && s.toks.length < 7) && (s.toks.length >= 3 || (s.toks.length >= 2 && NUMBERS.test(s.text))));
  // agreement lines are kept aside: they turn a proposal into a decision
  if (!kept.length && !raw.length) return empty;
  // 2. TF-IDF
  const df = new Map<string, number>();
  for (const s of kept) for (const t of new Set(s.toks)) df.set(t, (df.get(t) ?? 0) + 1);
  const N = kept.length || 1;
  const sents: Sent[] = kept.map((s, i) => {
    const tf = new Map<string, number>();
    for (const t of s.toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    const vec: Vec = new Map();
    for (const [t, c] of tf) vec.set(t, (1 + Math.log(c)) * Math.log((N + 1) / ((df.get(t) ?? 0) + 1) + 1));
    return { ...s, i, vec, score: 0, topic: 0 };
  });
  // 3. how central, and how much each carries
  const rank = textRank(sents.map((s) => s.vec));
  for (const s of sents) {
    const len = s.text.split(/\s+/).length;
    let v = rank[s.i] ?? 0;
    if (DECISION.test(s.text)) v += 0.45;
    if (spokenAction(s.text, { people, today: input.today, speaker: { id: s.userId, name: s.by } })) v += 0.35;
    if (NUMBERS.test(s.text)) v += 0.15;
    if (IMPORTANT.test(s.text)) v += 0.15;
    if (CONCERN.test(s.text)) v += 0.15;
    if (s.question) v -= 0.35;
    if (len < 6) v -= 0.2;
    if (len > 45) v -= 0.25;
    if (s.typed) v -= 0.05;
    s.score = v;
  }
  // a point for the minutes is a whole sentence: not a question, and not a scrap of one caught
  // mid-way ("40 on the header", "and the drawings") unless it decides or hands out something
  const whole = (s: Sent): boolean => !s.question && (DECISION.test(s.text) || (s.text.split(/\s+/).length >= 5 && !/^[\d(]|^(?:and|or|but|of|on|at|to|in|for|with|the)\b/i.test(s.text)));
  // 4. topics: the agenda when there is one, else where the subject changes
  const agenda = (input.agenda ?? []).map((a) => a.text.trim()).filter(Boolean);
  const topics: MinutesTopic[] = [];
  let groups: Sent[][] = [];
  let titles: string[] = [];
  if (agenda.length >= 2 && sents.length) {
    const avecs = agenda.map((a) => { const v: Vec = new Map(); for (const t of content(a)) v.set(t, Math.log((N + 1) / ((df.get(t) ?? 0) + 1) + 1) + 1); return v; });
    let cur = 0;
    for (const s of sents) {
      let best = -1, bv = 0.12;
      avecs.forEach((v, k) => { const c = cosine(s.vec, v) + (k === cur ? 0.04 : 0); if (c > bv) { bv = c; best = k; } });
      if (best >= 0) cur = best;
      s.topic = cur;
    }
    groups = agenda.map((_, k) => sents.filter((s) => s.topic === k));
    titles = agenda;
  } else {
    // the chair names the subject ("let's start with the cooling water header", "next is the pipe rack"): that is where a topic starts and what it is called
    const cues: Array<{ at: number; title: string }> = [];
    for (const r of raw) {
      const c = TOPIC_CUE.exec(r.text);
      if (!c) continue;
      const title = c[1].replace(/^(?:the|a|an|our)\s+/i, '').replace(/\s+(?:first|now|then|today|please|quickly)$/i, '').trim();
      if (title.split(/\s+/).length <= 7 && !/^(?:it|this|that|them|those|these|everyone|you|me|us)$/i.test(title)) cues.push({ at: r.at, title: title[0].toLocaleUpperCase() + title.slice(1) });
    }
    let starts: number[];
    let named: Array<string | null>;
    if (cues.length) {
      starts = []; named = [];
      for (const c of cues) {
        const i = sents.findIndex((s) => s.at >= c.at);
        if (i < 0) continue;
        if (starts.length && starts[starts.length - 1] === i) { named[named.length - 1] = c.title; continue; }
        starts.push(i); named.push(c.title);
      }
      if (!starts.length || starts[0] > 0) { starts.unshift(0); named.unshift(null); }
    } else {
      starts = segment(sents);
      named = starts.map(() => null);
    }
    groups = starts.map((st, k) => sents.slice(st, starts[k + 1] ?? sents.length));
    groups.forEach((g, k) => g.forEach((s) => { s.topic = k; }));
    // one subject all through: it is the meeting's own
    titles = groups.map((g, k) => named[k] ?? (groups.length === 1 ? input.title : keyphrase(g, df, N, names) || (k === 0 && named.some(Boolean) ? 'Opening' : `Discussion ${k + 1}`)));
  }
  groups.forEach((g, k) => {
    if (!g.length) return;
    const chosen = pick(g.filter(whole), Math.min(5, Math.max(1, Math.round(g.length / 6) + 1))).sort((a, b) => a.at - b.at);
    if (!chosen.length) return;
    topics.push({
      title: titles[k], from: g[0].at, to: g[g.length - 1].at, speakers: [...new Set(g.map((s) => s.by))],
      points: chosen.map((s) => ({ text: reword(s.text, s.by, keep), at: s.at, by: s.by })).filter((p) => p.text),
    });
  });
  // the chair named the same subject again straight after: one topic, not two
  for (let i = topics.length - 1; i > 0; i--) {
    const a = topics[i - 1], b = topics[i];
    if (a.title.toLowerCase() !== b.title.toLowerCase()) continue;
    a.to = Math.max(a.to, b.to);
    a.speakers = [...new Set([...a.speakers, ...b.speakers])];
    for (const p of b.points) if (!a.points.some((x) => x.text === p.text)) a.points.push(p);
    topics.splice(i, 1);
  }
  // 5. decisions: said outright, or a proposal others agreed to
  const decisions: MinutesPoint[] = [];
  const addDecision = (text: string, at: number, by: string, proposedBy: string | null, approvedBy: string | null) => {
    const v = new Map(content(text).map((t) => [t, 1]));
    if (!text || decisions.some((d) => cosine(new Map(content(d.text).map((t) => [t, 1])), v) > 0.6)) return;
    decisions.push({ text, at, by, status: 'approved', proposedBy, approvedBy });
  };
  /** A decision as a register states it: what is to be done ("Submit all FST isometrics through the portal"). */
  const statement = (t: string): string | null => {
    let x = stripEnd(t.replace(/^(?:(?:agreed|so|okay|ok|right|yes|fine|then|good)\b[,.!]?\s*)+/i, '').replace(LEAD, ''));
    x = x.replace(/^(?:we|they|everyone|all)(?: have| had)? (?:agreed|decided|finali[sz]ed|settled on|concluded|approved)(?: (?:to|that|on|upon))?\s+/i, '')
      .replace(/^it(?:'s| is| was| has been) (?:agreed|decided|approved|finali[sz]ed|settled|confirmed)(?: that| to)?\s+/i, '')
      .replace(/^(?:the )?decision is(?: that| to)?\s*:?\s*/i, '')
      .replace(/^(?:we(?:'ll| will| are going to| are gonna)|let(?:'s| us)) go (?:ahead )?with\s+/i, 'Go with ')
      .replace(/^(?:we(?:'ll| will| shall)|let(?:'s| us))\s+/i, '')
      .replace(/^we\s+/i, '');
    x = x.replace(/\bwe\b/gi, 'the team').replace(/\bour\b/gi, "the team's").replace(/\bus\b/g, 'the team');
    return x.split(/\s+/).length >= 3 ? sentenceCase(x) : null;
  };
  // the proposal a decision settles: said just before it by someone else, on the same thing
  const proposerOf = (i: number, toks: string[], by: string): string | null => {
    for (let j = i - 1; j >= Math.max(0, i - 5); j--) {
      const r = raw[j];
      if (r.by === by || !PROPOSAL.test(r.text)) continue;
      if (r.toks.filter((w) => toks.includes(w)).length >= 2) return r.by;
    }
    return null;
  };
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i];
    if (!DECISION.test(s.text) || s.question || !kept.includes(s)) continue;
    const text = statement(s.text) ?? reword(s.text, s.by, keep).replace(/^\S+ (?:noted|reported|felt|suggested) that /, 'It was agreed that ');
    const proposer = proposerOf(i, s.toks, s.by);
    addDecision(text, s.at, s.by, proposer ?? s.by, proposer ? s.by : null);
  }
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i];
    if (!PROPOSAL.test(p.text) || NAV.test(p.text) || p.toks.length < 3) continue;
    const yes = raw.slice(i + 1, i + 3).filter((r) => r.by !== p.by && AGREE.test(r.text) && !/\b(?:but|however|not sure|don't|no,)\b/i.test(r.text));
    const no = raw.slice(i + 1, i + 5).some((r) => r.by !== p.by && /^(?:no|nope|i (?:don't|do not) (?:think|agree)|not sure|wait|hold on)\b/i.test(r.text));
    if (!yes.length || no) continue;
    const what = stripEnd(p.text.replace(LEAD, '')).replace(/^(?:I (?:think|feel|believe)|maybe|perhaps)(?: that)?,?\s+/i, '').replace(/^(?:should we|shall we|can we|could we|why don't we|how about|what if we|let's|let us|i (?:suggest|propose|recommend)(?: that)?(?: we)?|my suggestion is(?: that)?(?: we)?|we (?:could|should|can)(?: just)?)\s+/i, '');
    if (what.split(/\s+/).length < 3) continue;
    addDecision(sentenceCase(what.replace(/\bwe\b/gi, 'the team').replace(/\bour\b/gi, "the team's")), p.at, p.by, p.by, yes[0].by);
  }
  // 6. action points: those logged, and those heard (not already logged)
  const logged = input.logged ?? [];
  const actions: MinutesAction[] = logged.map((a) => ({ task: a.text, owner: a.owner, due: a.due, at: 0, by: '', logged: a.ref, done: a.done }));
  const lv = logged.map((a) => new Map(content(a.text).map((t) => [t, 1] as [string, number])));
  for (const s of raw) {
    const a = spokenAction(s.text, { people, today: input.today, speaker: { id: s.userId, name: s.by } });
    if (!a || a.confidence < SUGGEST_MIN) continue;
    const v = new Map(content(a.task).map((t) => [t, 1] as [string, number]));
    if (lv.some((x) => cosine(x, v) > 0.5) || actions.some((x) => !x.logged && cosine(new Map(content(x.task).map((t) => [t, 1] as [string, number])), v) > 0.6)) continue;
    actions.push({ task: stripEnd(a.task), owner: a.owner?.name ?? null, due: a.due, at: s.at, by: s.by, logged: null, done: false });
  }
  // 7. questions nobody answered
  const questions: MinutesPoint[] = [];
  for (let i = 0; i < sents.length; i++) {
    const q = sents[i];
    if (!q.question || q.toks.length < 3) continue;
    // "Ravi, can you update the isometrics?" hands out work: it is an action point, not a question
    if (spokenAction(q.text, { people, today: input.today, speaker: { id: q.userId, name: q.by } })) continue;
    const answered = sents.slice(i + 1, i + 6).some((r) => r.by !== q.by && !r.question && [...q.vec.keys()].filter((k) => r.vec.has(k)).length >= 1)
      || raw.some((r) => r.at >= q.at && r.at - q.at < 60_000 && r.by !== q.by && /^(?:yes|no|yeah|yep|nope|it(?:'s| is)|we (?:did|have|will)|that(?:'s| is))\b/i.test(r.text));
    if (!answered) questions.push({ text: reword(q.text, q.by, keep), at: q.at, by: q.by });
  }
  // 8. the summary: an opening line, then the points that carry the meeting, across its topics
  const big = topics.filter((t) => t.points.length);
  const k = Math.min(7, Math.max(3, Math.round(Math.sqrt(sents.length))));
  const summaryPick = pick(sents.filter(whole), k).sort((a, b) => a.at - b.at);
  for (const t of big) if (!summaryPick.some((s) => s.at >= t.from && s.at <= t.to) && summaryPick.length < 7) {
    const best = sents.filter((s) => whole(s) && s.at >= t.from && s.at <= t.to).sort((a, b) => b.score - a.score)[0];
    if (best) summaryPick.push(best);
  }
  summaryPick.sort((a, b) => a.at - b.at);
  const mins = Math.max(1, Math.round((input.endedAt - input.startedAt) / 60_000));
  const who = speakers.filter((s) => s.share >= 3).map((s) => shortName(s.name));
  const covered = big.map((t) => t.title).filter((t) => t && t !== input.title).slice(0, 4);
  const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  const overview = sents.length
    ? `${list(who.slice(0, 6)) || 'The team'}${who.length > 6 ? ` and ${who.length - 6} others` : ''} met for ${mins} min${covered.length ? ` and discussed ${list(covered.map((c) => c.toLowerCase() === c ? c : c.replace(/^(\p{Lu})(\p{Ll})/u, (_m, a: string, b: string) => a.toLowerCase() + b)))}` : ''}.`
      + (() => {
        const parts: string[] = [];
        if (decisions.length) parts.push(`${decisions.length === 1 ? 'one decision was' : `${decisions.length} decisions were`} reached`);
        if (actions.length) parts.push(`${actions.length === 1 ? 'one action point was' : `${actions.length} action points were`} ${actions.some((a) => a.logged) ? 'recorded' : 'raised'}`);
        const s = parts.join(' and ');
        return s ? ` ${s[0].toUpperCase()}${s.slice(1)}.` : '';
      })()
    : '';
  return {
    overview,
    summary: summaryPick.map((s) => ({ text: reword(s.text, s.by, keep), at: s.at, by: s.by })).filter((p) => p.text),
    topics, decisions: decisions.sort((a, b) => a.at - b.at), actions, questions: questions.slice(0, 10), speakers,
    empty: !sents.length && !actions.length,
  };
}

/** The minutes as plain text (Copy recap, the email). */
export function minutesText(m: Minutes, hm: (t: number) => string): string[] {
  if (m.empty) return [];
  const out: string[] = ['MINUTES', `  ${m.overview}`, ''];
  if (m.summary.length) { out.push('  Summary'); for (const p of m.summary) out.push(`  • ${p.text}`); out.push(''); }
  for (const t of m.topics) { out.push(`  ${t.title} (${hm(t.from)}–${hm(t.to)})`); for (const p of t.points) out.push(`  • ${p.text}`); out.push(''); }
  if (m.decisions.length) { out.push('  Decisions'); for (const d of m.decisions) out.push(`  • ${d.text}`); out.push(''); }
  const heard = m.actions.filter((a) => !a.logged);
  if (heard.length) { out.push('  Action points heard (not yet logged)'); for (const a of heard) out.push(`  • ${a.task}${a.owner ? ` · ${a.owner}` : ''}${a.due ? ` · due ${a.due}` : ''}`); out.push(''); }
  if (m.questions.length) { out.push('  Open questions'); for (const q of m.questions) out.push(`  • ${q.text}`); out.push(''); }
  return out;
}
