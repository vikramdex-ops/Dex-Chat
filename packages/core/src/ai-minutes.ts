// AI minutes: what the office's language model is asked (a numbered transcript, a JSON schema)
// and the checks every answer goes through before anyone sees it. The model only proposes:
// a point must cite a transcript line whose words support it, a person must be someone in the
// meeting or named in the lines it cites, a date must have been said, and a decision marked
// approved must have been agreed to in the lines around it. What fails is dropped and counted;
// a decision or action point is never dropped for a wrong line number alone: it is linked to the
// one line that says it, or kept marked "please check".
import { distance, dueFrom, findPerson, indianDays } from './nib.ts';
import type { NibPerson } from './nib.ts';
import { subjectWords } from './decisions.ts';
import type { Minutes, MinutesAction, MinutesPoint, MinutesTopic } from './minutes.ts';

export interface AiLine { n: number; at: number; speaker: string; userId: string; text: string; typed?: boolean }

export const AI_MINUTES_SYSTEM = `You write the minutes of an engineering office's meeting from its numbered transcript.
Rules:
- Use ONLY what the transcript says. Never invent people, numbers, dates, documents or facts.
- Every item cites the number of the transcript line where it was said or settled ("line").
- A decision is a proposal the meeting accepted ("approved"), turned down ("rejected"), or explicitly left for later ("deferred").
- "proposed_by" is the person who first suggested it; "approved_by" is the person who then agreed to it or turned it down. They are usually two different people. Use the names in the transcript; use null when nobody did.
- When a proposal is turned down, write the proposal itself as the decision with status "rejected" (for example "Outsource the testing", rejected), not its opposite as approved.
- Cite the line where it was settled: the line that agrees to it or turns it down.
- An action point is work someone was asked to do or offered to do; give its owner and its due date exactly as said, or null.
- Work one person will do by a date ("Ravi will update the drawing by Friday") is an action point, never a decision. A decision is a choice the meeting made.
- Leave out small talk, greetings and talk about the call itself.
- Write in plain English, third person, past tense ("Ravi proposed…", "It was agreed…").`;

const nullable = (t: string) => ({ type: [t, 'null'] });
const point = { type: 'object', properties: { text: { type: 'string' }, line: { type: 'integer' } }, required: ['text', 'line'], additionalProperties: false };
export const AI_MINUTES_SCHEMA = {
  type: 'object',
  properties: {
    overview: { type: 'string' },
    summary: { type: 'array', items: point, maxItems: 6 },
    topics: { type: 'array', maxItems: 8, items: { type: 'object', properties: { title: { type: 'string' }, points: { type: 'array', items: point, maxItems: 5 } }, required: ['title', 'points'], additionalProperties: false } },
    decisions: { type: 'array', maxItems: 12, items: { type: 'object', properties: { decision: { type: 'string' }, status: { type: 'string', enum: ['approved', 'rejected', 'deferred'] }, proposed_by: nullable('string'), approved_by: nullable('string'), line: { type: 'integer' } }, required: ['decision', 'status', 'proposed_by', 'approved_by', 'line'], additionalProperties: false } },
    actions: { type: 'array', maxItems: 20, items: { type: 'object', properties: { task: { type: 'string' }, owner: nullable('string'), due: nullable('string'), line: { type: 'integer' } }, required: ['task', 'owner', 'due', 'line'], additionalProperties: false } },
    open_questions: { type: 'array', maxItems: 8, items: { type: 'object', properties: { question: { type: 'string' }, line: { type: 'integer' } }, required: ['question', 'line'], additionalProperties: false } },
  },
  required: ['overview', 'summary', 'topics', 'decisions', 'actions', 'open_questions'],
  additionalProperties: false,
} as const;

/** The answer as the model gives it. */
export interface AiDraft {
  overview: string;
  summary: Array<{ text: string; line: number }>;
  topics: Array<{ title: string; points: Array<{ text: string; line: number }> }>;
  decisions: Array<{ decision: string; status: 'approved' | 'rejected' | 'deferred'; proposed_by: string | null; approved_by: string | null; line: number }>;
  actions: Array<{ task: string; owner: string | null; due: string | null; line: number }>;
  open_questions: Array<{ question: string; line: number }>;
}

/** The prompt for one part of a meeting. */
export function aiMinutesPrompt(title: string, people: string[], lines: AiLine[], part?: { n: number; of: number }): string {
  return `Meeting: ${title}${part && part.of > 1 ? ` (part ${part.n} of ${part.of})` : ''}\nPeople: ${people.join(', ')}\nTranscript:\n`
    + lines.map((l) => `${l.n}. ${l.speaker}${l.typed ? ' (typed)' : ''}: ${l.text}`).join('\n');
}

/**
 * About how many tokens a text is for the model, on the safe side. Measured with Gemma 4's tokenizer
 * (11 Dec 2026): 12,000 characters of English came to about 3,650 tokens, of Tamil to 5,510 (the
 * system prompt and people included); Indian scripts take a token for every 2 characters or so. So
 * each character counts by its script.
 */
export function estimateTokens(text: string): number {
  let t = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    t += c < 0x250 ? 0.3 : 0.55; // Latin; anything else (Devanagari, Tamil, …) is costlier
  }
  return Math.ceil(t);
}

/** Parts of about `maxTokens` each (estimateTokens), cut between lines, each with a little of the part before for context. */
export function chunkLines(lines: AiLine[], maxTokens = 4_500): AiLine[][] {
  const out: AiLine[][] = [];
  let cur: AiLine[] = [];
  let size = 0;
  const cost = (l: AiLine) => estimateTokens(`${l.n}. ${l.speaker}: ${l.text}`) + 1;
  for (const l of lines) {
    const len = cost(l);
    if (cur.length && size + len > maxTokens) {
      out.push(cur);
      cur = cur.slice(-3);
      size = cur.reduce((a, x) => a + cost(x), 0);
    }
    cur.push(l);
    size += len;
  }
  if (cur.length) out.push(cur);
  return out;
}

// Hindi (Devanagari and romanised) and Tamil words too: English minutes of a Hindi or Tamil meeting
// are checked against what was said in it. `\b` does not work on Indian scripts (a vowel sign is not
// a "word" character), so whole words are fenced with letter-and-mark lookarounds.
const words = (alts: string) => new RegExp(`(?<![\\p{L}\\p{M}])(?:${alts})(?![\\p{L}\\p{M}])`, 'iu');
const either = (a: RegExp, b: RegExp) => ({ test: (t: string) => a.test(t) || b.test(t) });
const APPROVE = either(/\b(?:agree[ds]?|approv\w*|decid\w*|go (?:ahead )?with|go ahead|fine|okay|ok|yes|yeah|sounds good|makes sense|let's|let us|we will|we'll|done|confirm\w*|settled|final\w*|accept\w*|sure|right|correct)\b/i,
  words('ठीक है|ठीक|हाँ|हां|सही है|मंज़ूर|मंजूर|पक्का|तय है|तय हुआ|तय किया|फ़ैसला|फैसला|theek hai|thik hai|theek|haan|sahi hai|manzoor|manjoor|pakka|tay hai|சரி|ஆமா|ஆமாம்|சம்மதம்|ஓகே|பண்ணலாம்|போடலாம்|பண்ணுங்க|முடிவு[\\p{L}\\p{M}]*|sari|seri|aama|aamam|sammatham|pannalam'));
const OWN_RULING = /\b(?:not|no|never|stays?|keeps?|kept|remains?|instead|rather than|without|in[- ]house)\b/i;
const PROPOSES = either(/\b(?:propos\w*|suggest\w*|recommend\w*|how about|what if|why don't we|should we|shall we|could we)\b/i,
  words('क्यों न|सुझाव|प्रस्ताव|kyun na|kyon na|sujhav|பரிந்துரை|பண்ணலாமா|போடலாமா'));
// one person given work with a date ("Ravi will update the layout drawing by Friday"): an action point, whatever the model called it
const ASSIGNS = /^\W*(?:(?:and|so|then|okay|ok)\W+)?(?!(?:we|it|this|that|they|there)\b)([\p{L}][\p{L}.']*)\s+(?:will|shall|is going to|to)\s+\p{L}+.*\b(?:by|before|on)\s+((?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|today|tonight|next\s+\p{L}+|(?:the\s+)?end\s+of\s+(?:the\s+)?\p{L}+|\d{1,2}(?:st|nd|rd|th)?(?:\s+\p{L}+)?))/iu;
const SETTLES = /\b(?:agree[ds]?|decid\w*|approv\w*|settled|go (?:ahead )?with)\b/i;
const STRONG_NO = either(/^(?:no|nope)\b|\b(?:don't agree|do not agree|disagree|let's not|let us not|rather not|not now|i object)\b/i,
  // "नहीं, …" / "இல்லை, …" first; "नहीं करेंगे" (we won't); "வேண்டாம்" (don't), "முடியாது" (can't)
  new RegExp(`^[\\s\\p{P}]*(?:नहीं|नही|nahi|nahin|இல்லை|இல்ல|illa|illai)(?![\\p{L}\\p{M}])|${words('नहीं करेंगे|नहीं करना|मत करो|मना है|nahi karenge|nahin karenge|mat karo|வேண்டாம்|வேணாம்|முடியாது|கூடாது|vendam|venam|venaam|mudiyathu|mudiyadhu|koodathu').source}`, 'iu'));
const REJECT = either(/\b(?:no|not|don't|do not|won't|reject\w*|rather|instead|keep|disagree|against|let's not|not now|later|next week|hold)\b/i,
  words('नहीं|नही|मत|मना|रहने दो|बाद में|nahi|nahin|mat|mana|rehne do|baad mein|இல்லை|இல்ல|வேண்டாம்|வேணாம்|முடியாது|கூடாது|அப்புறம்|illa|illai|vendam|venam|venaam|mudiyathu|mudiyadhu|koodathu|appuram'));

// the speaker takes the work on ("I will send…", "मैं … भेजूँगा", "நான் … அனுப்புகிறேன்"): the owner, when the model names none
const MINE = either(/\bI(?:['’]ll| will| shall|['’]m going to| am going to)\b/, new RegExp(`${words('मैं|main|நான்|naan').source}.*(?:[ूऊ][ँं]ग[ाी]|oonga|unga|ூங்|றேன்|ேன்)(?![\\p{L}\\p{M}])`, 'u'));
/**
 * The model sometimes writes the line it cites into the words as well: "… is closed (line 8)."
 * Taken out only beside the line the item cites (`n`): "(line 205)" may be a pipe's number.
 */
const uncite = (t: string, n: number): string => t.replace(/\s*[([](?:see )?lines? ([\d\s,&–-]+(?:and \d+)?)[)\]]/gi, (m, nums: string) => ((nums.match(/\d+/g) ?? []).some((x) => Math.abs(Number(x) - n) <= 5) ? '' : m)).trim();

export interface CheckContext { lines: AiLine[]; people: NibPerson[]; today: string }

/**
 * The model's answer, checked against the transcript. Returns minutes and how many items were
 * dropped. `speakers` comes from the transcript itself (who spoke how much).
 */
export function checkAiDraft(drafts: AiDraft[], ctx: CheckContext, meta: { model: string; at: number; speakers: Minutes['speakers'] }): Minutes {
  const byN = new Map(ctx.lines.map((l) => [l.n, l]));
  let checked = 0, dropped = 0;
  const near = (n: number, r: number) => ctx.lines.filter((l) => Math.abs(l.n - n) <= r);
  const nearText = (n: number, r: number) => near(n, r).map((l) => l.text).join(' ');
  /** Enough of its words are in `said`. */
  const enough = (text: string, said: string): boolean => {
    const want = subjectWords(text);
    if (!want.length) return false;
    const have = new Set([...subjectWords(said), ...indianDays(said).flatMap(subjectWords)]);
    return want.filter((w) => have.has(w)).length >= Math.min(3, Math.max(1, Math.ceil(want.length * 0.4)));
  };
  /** Its words appear in the lines around the one it cites. */
  const supported = (text: string, n: number): boolean => byN.has(n) && enough(text, nearText(n, 2));
  const who = (name: string) => findPerson(name, ctx.people)?.name ?? name.trim();
  /**
   * A decision or action point whose cited line does not support it (in a long meeting the model
   * can cite 1725 for 1275): the one line in the whole meeting that says it, said by or naming one
   * of `names`, takes its place ("line corrected"); with none, or more than one, it stays as cited
   * and is shown "please check" instead of being dropped.
   */
  /** Who does it: the person named; the speaker, when nobody is and the line says "I will". */
  const owner = (a: { owner: string | null; line: number }): string | null => {
    const l = byN.get(a.line);
    const named = person(a.owner, a.line);
    return named ?? (l && MINE.test(l.text) && (!a.owner?.trim() || words('i|me|speaker|null|none|मैं|நான்').test(a.owner)) ? who(l.speaker) : null);
  };
  const marks = new WeakMap<object, 'line' | 'unsure'>();
  const relink = <T extends { line: number }>(x: T, text: string, names: Array<string | null>): T => {
    if (supported(text, x.line)) return x;
    const named = names.filter((n): n is string => !!n?.trim()).map((n) => ({ name: who(n), first: n.trim().split(/\s+/)[0].replace(/[^\p{L}\p{M}]/gu, '') }));
    const by = (l: AiLine) => named.some((p) => p.name === who(l.speaker) || (p.first.length > 1 && new RegExp(`(?<![\\p{L}\\p{M}])${p.first}(?![\\p{L}\\p{M}])`, 'iu').test(l.text)));
    const found = named.length ? ctx.lines.filter((l) => enough(text, l.text) && by(l)) : [];
    const y = found.length === 1 ? { ...x, line: found[0].n } : x;
    marks.set(y, found.length === 1 ? 'line' : 'unsure');
    return y;
  };
  /** A person in the meeting, or a name said in the cited lines; else nobody. */
  const person = (name: string | null, n: number): string | null => {
    if (!name || /^(?:null|none|nobody|n\/a|unknown|team|everyone|all)$/i.test(name.trim())) return null;
    const p = findPerson(name, ctx.people);
    if (p) return p.name;
    const first = name.trim().split(/\s+/)[0].replace(/[^\p{L}\p{M}]/gu, ''); // a name with no letters in it matches anything: nobody
    if (!first) return null;
    const said = nearText(n, 3);
    // said there, or a name one letter off it: the speech model wrote "Rabi" where Ravi was asked
    if (words(first).test(said) || (said.match(/\p{Lu}\p{L}{3,}/gu) ?? []).some((w) => first.length >= 4 && distance(w.toLowerCase(), first.toLowerCase()) === 1)) return name.trim();
    return null;
  };
  const accept = <T>(ok: boolean, v: T): T | null => { checked++; if (!ok) { dropped++; return null; } return v; };
  const pt = (p: { text: string; line: number }): MinutesPoint | null => {
    const l = byN.get(p.line);
    return accept(!!l && supported(p.text, p.line), l ? { text: p.text.trim(), at: l.at, by: l.speaker } : null as never);
  };
  const same = (a: string, b: string) => { const A = new Set(subjectWords(a)); const B = subjectWords(b); return B.length > 0 && B.filter((w) => A.has(w)).length / Math.max(A.size, B.length) >= 0.6; };

  const summary: MinutesPoint[] = [];
  const topics: MinutesTopic[] = [];
  const decisions: MinutesPoint[] = [];
  const actions: MinutesAction[] = [];
  const questions: MinutesPoint[] = [];
  // each "no" goes to the one proposal it is about: one just before it, not the speaker's own, with the most words in common
  const vetoed = new Set<AiDraft['decisions'][number]>();
  drafts = drafts.map((d) => ({
    ...d,
    summary: (d.summary ?? []).map((s) => ({ ...s, text: uncite(s.text, s.line) })),
    topics: (d.topics ?? []).map((t) => ({ ...t, points: (t.points ?? []).map((s) => ({ ...s, text: uncite(s.text, s.line) })) })),
    decisions: (d.decisions ?? []).map((x) => ({ ...x, decision: uncite(x.decision, x.line) })).map((x) => relink(x, x.decision, [x.proposed_by, x.approved_by])),
    actions: (d.actions ?? []).map((a) => ({ ...a, task: uncite(a.task, a.line) })).map((a) => relink(a, a.task, [a.owner])),
    open_questions: (d.open_questions ?? []).map((q) => ({ ...q, question: uncite(q.question, q.line) })),
  }));
  let unsure = 0;
  const all = drafts.flatMap((d) => d.decisions);
  for (const l of ctx.lines) {
    if (!STRONG_NO.test(l.text)) continue;
    const said = new Set(subjectWords(l.text));
    let best: AiDraft['decisions'][number] | null = null, bestN = 0;
    for (const x of all) {
      if (l.n < x.line - 1 || l.n > x.line + 3) continue;
      // the model wrote down the ruling itself ("it stays in house, not outsourced"), made in this very line or by this very person: that is no "no" to it
      const who = findPerson(l.speaker, ctx.people)?.name ?? l.speaker;
      const ruler = x.approved_by ? findPerson(x.approved_by, ctx.people)?.name ?? x.approved_by : null;
      if (OWN_RULING.test(x.decision) && (x.line === l.n || ruler === who)) continue;
      const by = x.proposed_by ? findPerson(x.proposed_by, ctx.people)?.name ?? x.proposed_by : null;
      if (by && (findPerson(l.speaker, ctx.people)?.name ?? l.speaker) === by) continue;
      const n = subjectWords(x.decision).filter((w) => said.has(w)).length;
      if (n > bestN) { bestN = n; best = x; }
    }
    if (best) vetoed.add(best);
  }
  for (const d of drafts) {
    for (const s of d.summary ?? []) { const p = pt(s); if (p && !summary.some((x) => same(x.text, p.text))) summary.push(p); }
    for (const t of d.topics ?? []) {
      const points = (t.points ?? []).map(pt).filter((p): p is MinutesPoint => !!p);
      if (!points.length) continue;
      const at = points.map((p) => p.at);
      const had = topics.find((x) => same(x.title, t.title));
      if (had) { had.points.push(...points); had.to = Math.max(had.to, ...at); continue; }
      topics.push({ title: t.title.trim(), from: Math.min(...at), to: Math.max(...at), speakers: [...new Set(points.map((p) => p.by))], points });
    }
    // the same work twice; the same few words for two people ("send the line list", "update the line list") are two
    const again = (a: AiDraft['actions'][number]) => actions.some((y) => same(y.task, a.task) && (!y.owner || !owner(a) || y.owner === owner(a)));
    const given: AiDraft['actions'] = [];
    for (const x of d.decisions) {
      const l = byN.get(x.line);
      if (marks.get(x) === 'unsure') {
        checked++;
        if (decisions.some((y) => same(y.text, x.decision))) continue;
        unsure++; // nothing in the meeting says it where the model said: a person looks
        decisions.push({ text: x.decision.trim(), at: l?.at ?? 0, by: l?.speaker ?? '', status: 'deferred', proposedBy: null, approvedBy: null, check: 'unsure' });
        continue;
      }
      if (!accept(!!l && supported(x.decision, x.line), true)) continue;
      const work = ASSIGNS.exec(l!.text);
      if (work && !SETTLES.test(l!.text)) { given.push({ task: x.decision, owner: /^i$/i.test(work[1]) ? l!.speaker : work[1], due: work[2], line: x.line }); continue; }
      const around = near(x.line, 4);
      let proposed = person(x.proposed_by, x.line);
      const approved = person(x.approved_by, x.line);
      // the model named one person as proposer and approver: if someone else put it forward there or just before, it was theirs
      if (proposed && proposed === approved) {
        const want = new Set(subjectWords(x.decision));
        const first = ctx.lines.filter((a) => a.n <= x.line && a.n >= x.line - 3 && PROPOSES.test(a.text) && (findPerson(a.speaker, ctx.people)?.name ?? a.speaker) !== proposed && subjectWords(a.text).filter((w) => want.has(w)).length >= 2).pop();
        if (first) proposed = findPerson(first.speaker, ctx.people)?.name ?? first.speaker;
      }
      // "approved" needs someone agreeing nearby; "rejected" needs someone saying no
      let status = x.status;
      if (status === 'approved' && !around.some((a) => APPROVE.test(a.text))) status = 'deferred';
      // someone said no to it: never shown as approved; a person decides
      if (status === 'approved' && vetoed.has(x)) status = 'deferred';
      if (status === 'rejected' && !around.some((a) => REJECT.test(a.text))) status = 'deferred';
      if (decisions.some((y) => same(y.text, x.decision))) continue;
      decisions.push({ text: x.decision.trim(), at: l!.at, by: l!.speaker, status, proposedBy: proposed, approvedBy: status === 'deferred' ? null : approved, ...(marks.get(x) === 'line' ? { check: 'line' as const } : {}) });
    }
    for (const a of [...d.actions, ...given]) {
      const l = byN.get(a.line);
      if (marks.get(a) === 'unsure') {
        checked++;
        if (again(a)) continue;
        unsure++; // its owner only if in the meeting; its date was not found said, so none
        actions.push({ task: a.task.trim().replace(/\.$/, ''), owner: owner(a), due: null, at: l?.at ?? 0, by: l?.speaker ?? '', logged: null, done: false, check: 'unsure' });
        continue;
      }
      if (!accept(!!l && supported(a.task, a.line), true)) continue;
      // a date only when it was said there
      let due: string | null = null;
      if (a.due) {
        const said = nearText(a.line, 2).toLowerCase();
        const dueWords = a.due.toLowerCase().split(/[\s,]+/).filter((w) => w.length > 2 && !/^(?:by|the|end|of|on|before)$/.test(w));
        // a bare Hindi or Tamil day ("गुरुवार") counts as "by" it
        const meant = [`by ${a.due}`, a.due, `${a.due} तक`, `${a.due}கிழமை`].map((t) => dueFrom(t, ctx.today)?.due).find(Boolean) ?? null;
        // said in its words ("by Friday"), or the same day said another way ("बुधवार तक" for "Wednesday")
        if (dueWords.some((w) => said.includes(w)) || (meant && near(a.line, 2).some((l) => dueFrom(l.text, ctx.today)?.due === meant))) due = meant ?? a.due;
      }
      if (again(a)) continue;
      actions.push({ task: a.task.trim().replace(/\.$/, ''), owner: owner(a), due, at: l!.at, by: l!.speaker, logged: null, done: false, ...(marks.get(a) === 'line' ? { check: 'line' as const } : {}) });
    }
    for (const q of d.open_questions ?? []) { const p = pt({ text: q.question, line: q.line }); if (p && !questions.some((x) => same(x.text, p.text))) questions.push(p); }
  }
  const overview = drafts.map((d) => d.overview?.trim()).filter(Boolean)[0] ?? '';
  const empty = !summary.length && !topics.length && !decisions.length && !actions.length;
  return {
    overview, summary: summary.slice(0, 7), topics, decisions, actions, questions: questions.slice(0, 10), speakers: meta.speakers, empty,
    ai: { model: meta.model, at: meta.at, checked, dropped, ...(unsure ? { unsure } : {}) },
  };
}

/**
 * The check pass after a whole-meeting answer: the model reads its own minutes against the whole
 * transcript once more, for what was changed, reversed or qualified later in the meeting.
 */
export const AI_VERIFY_PROMPT = 'Check your minutes against the whole transcript above, item by item. For every decision and action point: was it later changed, reversed, cancelled or qualified in the meeting? If so, correct it: a cancelled or replaced decision is not shown as approved. Was anything important said later left out, such as a date that cannot be met or a problem still open? Add it. Did anyone commit to doing something ("I will…", "we will…", or asked by someone to do it) that is not in action points, even if you mentioned it in a topic? Every such commitment is an action point with its owner and its date as said. Keep only what the transcript supports, and cite lines as before; when something is unclear, put it under open questions instead of guessing. Give the complete corrected minutes in the same format.';

/** For a long meeting written in parts: one opening line and summary from the parts' own. */
export const AI_MERGE_SCHEMA = {
  type: 'object',
  properties: { overview: { type: 'string' }, summary: { type: 'array', items: point, maxItems: 7 } },
  required: ['overview', 'summary'], additionalProperties: false,
} as const;
export const aiMergePrompt = (title: string, parts: AiDraft[]): string =>
  `Meeting: ${title}. It was written in ${parts.length} parts. Write one overview sentence and at most 7 summary points for the whole meeting, using only these points and keeping their line numbers:\n`
  + parts.flatMap((p, i) => [`Part ${i + 1}: ${p.overview}`, ...p.summary.map((s) => `- (line ${s.line}) ${s.text}`)]).join('\n');

/** The state of the engine and its model on one PC. */
export interface EngineStatus {
  engine: boolean; model: string; ready: boolean;
  downloading: { received: number; total: number } | null;
  running: boolean; queued: number; error: string | null;
  dir: string;
  moving: { received: number; total: number } | null;
}
/** What the hub tells the office PC that runs the models (or that it no longer does). */
export interface ModelPcOrder { on: boolean; model?: string; download?: boolean; folder?: string }

/** The office language model as an administrator sees it. */
export interface AiStatus {
  engine: boolean;
  model: string;
  ready: boolean;
  downloading: { received: number; total: number } | null;
  running: boolean;
  queued: number;
  error: string | null;
  /** The folder on the hub the models are kept in. */
  dir?: string;
  /** Moving them to another folder (bytes). */
  moving?: { received: number; total: number } | null;
  /** The office PC that runs the models instead of the hub's; null: the hub's own PC. */
  pc?: { deviceId: string; name: string; online: boolean } | null;
  /** Each model's download, its helper included. */
  models: Array<{ id: string; name: string; params: string; license: string; size: number }>;
  /** The embedding model (searching Office memory by meaning). */
  embed?: { ready: boolean; downloading: { received: number; total: number } | null };
  /** The latest meeting to be written: its state, when, how many lines, why it failed, and the model that wrote it (it may not be the one chosen now). */
  last?: { title: string; state: AiMinutesState; at: number; error: string | null; lines: number | null; model?: string | null } | null;
}
export type AiMinutesState = 'queued' | 'running' | 'done' | 'failed' | 'off';

declare module './protocol.ts' {
  interface OfficePolicy {
    /** The office language model writes meetings' minutes and drafts their decisions (on the hub, nothing leaves it). */
    aiMinutes?: boolean;
    /** Which model (llm.ts on the hub). */
    aiModel?: string;
  }
  interface Ops {
    /** Write the minutes again (the organiser, the note-taker, administrators). */
    'meet.minutes.redo': { req: { occurrenceId: string }; res: { state: AiMinutesState } };
    'admin.ai.get': { req: Record<string, never>; res: AiStatus };
    /** Download the chosen model to the hub (checked against its SHA-256). */
    'admin.ai.download': { req: Record<string, never>; res: AiStatus };
    'admin.ai.remove': { req: { id: string }; res: AiStatus };
    /** Keep the models in another folder on the hub (moved there; progress as admin.ai events). */
    'admin.ai.folder': { req: { dir: string }; res: AiStatus };
    /** Run the models on the PC that asks (`here`), or on the hub's PC again. */
    'admin.ai.pc': { req: { here: boolean }; res: AiStatus };
    /** An app says how its engine is, and as it connects which questions it is still answering; the hub says whether it runs the models. */
    'ai.pc.state': { req: { status: EngineStatus | null; working?: string[] }; res: ModelPcOrder };
    /** The model PC's answer to a question. */
    'ai.pc.answer': { req: { id: string; status: number; text: string; error?: string }; res: Record<string, never> };
  }
  interface Events {
    'admin.ai': AiStatus;
    /** To the model PC only: what it runs, a question for the engine, and one no longer wanted. */
    'ai.pc.order': ModelPcOrder;
    'ai.pc.ask': { id: string; path: string; body: unknown };
    'ai.pc.cancel': { id: string };
    /** To the thread's people: the office model started on a meeting's minutes, finished them, or failed (the rules' stand). */
    'meet.minutesState': { occurrenceId: string; title: string; state: 'running' | 'done' | 'failed'; error: string | null };
  }
}

declare module './meet-threads.ts' {
  interface MeetRecap {
    /** Whether the minutes shown were written by the office model, are being written, or are the rules'. */
    aiState?: AiMinutesState;
    /** Why the model's minutes failed (the rules' are shown). */
    aiError?: string | null;
    /** The rule-written minutes, when the model's are shown. */
    minutesRules?: import('./minutes.ts').Minutes;
    decisionRecords?: import('./decisions.ts').DecisionRecord[];
    decisionDrafts?: import('./decisions.ts').DecisionDraft[];
  }
}
