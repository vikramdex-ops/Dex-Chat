// AI minutes with a stand-in engine: a meeting that fits is written in one answer and then a check
// pass; one that does not, part by part; while a meeting runs the transcript is read in ahead
// (listening along) with the very question the end asks, so the engine's cache holds; and the
// models' folder moves with nothing half moved.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AI_VERIFY_PROMPT } from '@dex/core';
import type { AiDraft, AiLine, MeetOccurrence, Minutes } from '@dex/core';
import { MeetAi } from '../src/meet-ai.ts';
import { EMBED_MODELS, LLM_MODELS, Llm, engineArgs } from '../src/llm.ts';
import type { ChatMessage } from '../src/llm.ts';

const t0 = Date.parse('2026-12-11T10:00:00');
const said: Array<[string, string]> = [
  ['Ravi Kumar', 'I propose we change the cooling water header from 8 inch to 10 inch.'],
  ['Priya Raman', 'Agreed, go with 10 inch for the header.'],
  ['Ravi Kumar', 'And the fire water line on the north rack second tier?'],
  ['Priya Raman', 'No, the north rack is full. Keep it off the rack.'],
  ['Leela Iyer', 'I will rerun Caesar for the header by Wednesday.'],
];
const people = [{ id: 'r', name: 'Ravi Kumar' }, { id: 'p', name: 'Priya Raman' }, { id: 'l', name: 'Leela Iyer' }];
const empty: Minutes = { overview: '', summary: [], topics: [], decisions: [], actions: [], questions: [], speakers: [], empty: true };
const draft = (fire: 'approved' | 'rejected'): AiDraft => ({
  overview: 'Cooling water header and rack.', summary: [], topics: [], open_questions: [],
  decisions: [
    { decision: 'Change the cooling water header from 8 inch to 10 inch', status: 'approved', proposed_by: 'Ravi Kumar', approved_by: 'Priya Raman', line: 2 },
    { decision: 'Put the fire water line on the north rack second tier', status: fire, proposed_by: 'Ravi Kumar', approved_by: 'Priya Raman', line: 4 },
  ],
  actions: [{ task: 'Rerun Caesar for the header', owner: 'Leela Iyer', due: 'Wednesday', line: 5 }],
});

function setup(opts: { context: number; lines?: Array<[string, string]>; at?: (i: number) => number; verifyFails?: boolean }) {
  let now = t0 + 3600_000;
  const lines: Array<AiLine & { id: string }> = (opts.lines ?? said).map(([speaker, text], i) => ({ id: `l${i}`, n: i + 1, at: opts.at?.(i) ?? t0 + i * 20_000, speaker, userId: speaker, text }));
  const occ = { id: 'o1', title: 'Rack review', startedAt: t0, state: 'live', hostId: 'p', convId: 'c1' } as unknown as MeetOccurrence;
  const calls: Array<{ kind: 'answer' | 'json' | 'prefill' | 'tokens'; messages?: ChatMessage[] }> = [];
  const written: Array<{ m: Minutes; source: string }> = [];
  const llm = {
    available: () => true,
    tokens: async (text: string) => { calls.push({ kind: 'tokens' }); return Math.ceil(text.length / 4); },
    prefill: async (messages: ChatMessage[]) => { calls.push({ kind: 'prefill', messages }); return true; },
    answer: async (messages: ChatMessage[]) => { calls.push({ kind: 'answer', messages }); const v = draft('approved'); return { value: v, text: JSON.stringify(v, null, 1) }; },
    json: async (messages: ChatMessage[]) => {
      calls.push({ kind: 'json', messages });
      if (messages.at(-1)?.content === AI_VERIFY_PROMPT && opts.verifyFails) throw new Error('not JSON');
      return draft(messages.at(-1)?.content === AI_VERIFY_PROMPT ? 'rejected' : 'approved');
    },
  };
  const ai = new MeetAi({
    db: new DatabaseSync(':memory:'), llm: llm as unknown as Llm,
    enabled: () => true, modelId: () => 'gemma4-26b-a4b', occurrence: () => occ,
    lines: () => lines, people: () => people, ruleMinutes: () => empty,
    written: async (_o, m, _l, source) => { written.push({ m, source }); },
    log: () => {}, now: () => now, context: () => opts.context,
  });
  const done = async () => { for (let i = 0; i < 200 && ['queued', 'running'].includes(ai.state('o1').state); i++) await new Promise((r) => setImmediate(r)); };
  return { ai, occ, lines, calls, written, done, setNow: (t: number) => { now = t; } };
}

test('a meeting that fits: one whole answer, then a check pass that sees the answer word for word', async () => {
  const s = setup({ context: 65536 });
  s.ai.queue('o1');
  await s.done();
  const kinds = s.calls.map((c) => c.kind);
  assert.deepEqual(kinds, ['tokens', 'answer', 'json']);
  const check = s.calls[2].messages!;
  assert.equal(check.length, 4);
  assert.deepEqual(check.slice(0, 2), s.calls[1].messages);
  assert.equal(check[2].role, 'assistant');
  assert.equal(check[2].content, JSON.stringify(draft('approved'), null, 1));
  assert.equal(check[3].content, AI_VERIFY_PROMPT);
  // the check pass corrected the fire water line: turned down, as the transcript says
  const m = s.written[0].m;
  assert.equal(s.written[0].source, 'ai');
  assert.deepEqual(m.decisions.map((d) => d.status), ['approved', 'rejected']);
  assert.equal(m.actions[0].due, '2026-12-16');
});

test('the check pass fails: the first answer stands, checked as usual', async () => {
  const s = setup({ context: 65536, verifyFails: true });
  s.ai.queue('o1');
  await s.done();
  assert.equal(s.ai.state('o1').state, 'done');
  assert.equal(s.ai.last()?.model, s.ai.state('o1').model, 'Control room is told which model wrote them');
  assert.ok(s.ai.last()?.model);
  // the first answer called it approved; the hub's own check sees the "No" and does not show it approved
  assert.notEqual(s.written[0].m.decisions[1].status, 'approved');
});

test('a meeting longer than one answer takes is written in parts, with no check pass', async () => {
  const long: Array<[string, string]> = Array.from({ length: 400 }, (_, i) => [i % 2 ? 'Ravi Kumar' : 'Priya Raman', `Line ${i} about the cooling water header support spacing and the rack loading for the pump area.`]);
  const s = setup({ context: 12_000, lines: long });
  s.ai.queue('o1');
  await s.done();
  const kinds = s.calls.map((c) => c.kind);
  assert.equal(kinds.filter((k) => k === 'answer').length, 0);
  assert.ok(kinds.filter((k) => k === 'json').length > 2, kinds.join(','));
  assert.ok(s.calls.filter((c) => c.kind === 'json').every((c) => c.messages!.at(-1)!.content !== AI_VERIFY_PROMPT));
});

test('listening along: the transcript so far is read in with the same question the end asks', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const many: Array<[string, string]> = Array.from({ length: 50 }, (_, i) => [i % 2 ? 'Ravi Kumar' : 'Priya Raman', `Point ${i} on the header.`]);
    const s = setup({ context: 65536, lines: many });
    s.ai.heard('o1');
    s.ai.heard('o1');
    mock.timers.tick(60_000);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    const pre = s.calls.filter((c) => c.kind === 'prefill');
    assert.equal(pre.length, 1);
    // nothing new: no second read
    mock.timers.tick(60_000);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    assert.equal(s.calls.filter((c) => c.kind === 'prefill').length, 1);
    s.ai.queue('o1');
    await s.done();
    // the end's question starts with exactly what was read in
    assert.deepEqual(s.calls.find((c) => c.kind === 'answer')!.messages, pre[0].messages);
  } finally {
    mock.timers.reset();
  }
});

test('listening along: someone who speaks later, or a new title, does not change what was read in', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const many: Array<[string, string]> = Array.from({ length: 50 }, (_, i) => [i % 2 ? 'Ravi Kumar' : 'Priya Raman', `Point ${i} on the header.`]);
    const s = setup({ context: 65536, lines: many });
    s.ai.heard('o1');
    mock.timers.tick(60_000);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    const pre = s.calls.find((c) => c.kind === 'prefill')!.messages!;
    s.lines.push({ id: 'late', n: 51, at: t0 + 60 * 20_000, speaker: 'Asha Rao', userId: 'asha', text: 'Sorry I am late; the rack drawing is ready.' });
    (s.occ as { title: string }).title = 'Rack review (renamed)';
    s.ai.queue('o1');
    await s.done();
    const end = s.calls.find((c) => c.kind === 'answer')!.messages!;
    assert.equal(end[0].content, pre[0].content);
    // the end's prompt is what was read in, with the new lines after it
    assert.ok(end[1].content.startsWith(pre[1].content), end[1].content.slice(0, 200));
    assert.match(end[1].content, /51\. Asha Rao: Sorry I am late/);
  } finally {
    mock.timers.reset();
  }
});

test('listening along leaves out lines too new to have settled', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const many: Array<[string, string]> = Array.from({ length: 60 }, (_, i) => ['Ravi Kumar', `Point ${i}.`]);
    // the last 10 lines were heard in the last 30 seconds
    const s = setup({ context: 65536, lines: many, at: (i) => (i < 50 ? t0 : t0 + 3600_000 - 10_000) });
    s.ai.heard('o1');
    mock.timers.tick(60_000);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    const pre = s.calls.find((c) => c.kind === 'prefill')!;
    assert.match(pre.messages![1].content, /50\. Ravi Kumar: Point 49\.$/);
  } finally {
    mock.timers.reset();
  }
});

test('nobody chose a model: a hub with only the former default goes on with it; a choice, or Gemma downloaded, wins', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-models-'));
  const dir = path.join(root, 'models');
  fs.mkdirSync(dir);
  const gemma = LLM_MODELS[0], qwen = LLM_MODELS.find((m) => m.id === 'qwen3-4b-2507')!;
  const put = (f: string) => { for (const x of [f, `${f}.ok`]) fs.writeFileSync(path.join(dir, x), 'x'); };
  let chosen: string | undefined;
  const llm = new Llm({ dataDir: root, model: () => chosen, log: () => {} });
  const now = () => { const s = llm.status(); return [s.model, s.ready]; };
  assert.deepEqual(now(), [gemma.id, false], 'a new hub: the default, to be downloaded');
  put(qwen.file);
  assert.deepEqual(now(), [qwen.id, true], 'updated: the minutes go on as before');
  chosen = gemma.id;
  assert.deepEqual(now(), [gemma.id, false], 'chosen by an administrator');
  chosen = undefined;
  put(gemma.file);
  assert.deepEqual(now(), [qwen.id, true], 'Gemma without its helper is not all there');
  put(gemma.helper!.file);
  assert.deepEqual(now(), [gemma.id, true]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('every minutes model leaves the hub PC its processor and memory: four threads, low priority, no old prompts kept', () => {
  const val = (a: string[], k: string) => { assert.equal(a.filter((x) => x === k).length, 1, k); return a[a.indexOf(k) + 1]; };
  for (const m of LLM_MODELS) {
    const a = engineArgs(m, 'chat', 1, 12, (f) => f.file);
    assert.deepEqual(['-t', '--prio', '--poll', '--cache-ram'].map((k) => val(a, k)), ['4', '-1', '0', '0'], m.id);
    assert.equal(val(engineArgs(m, 'chat', 1, 2, (f) => f.file), '-t'), '1', 'a small PC keeps a core');
  }
});

test('the models folder moves, the engine\'s files with it, and a second move to the same place does nothing', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dex-models-'));
  const m = LLM_MODELS[0];
  const from = path.join(root, 'models');
  fs.mkdirSync(from);
  for (const f of [m.file, `${m.file}.ok`, m.helper!.file, `${m.helper!.file}.ok`, 'someone-elses.txt']) fs.writeFileSync(path.join(from, f), 'x');
  const llm = new Llm({ dataDir: root, model: () => m.id, log: () => {} });
  const embed = new Llm({ dataDir: root, model: () => EMBED_MODELS[0].id, kind: 'embed', log: () => {} });
  assert.equal(llm.status().dir, from);
  const to = path.join(root, 'elsewhere', 'models');
  await llm.moveTo(to);
  await embed.moveTo(to);
  assert.equal(llm.status().dir, to);
  assert.deepEqual(fs.readdirSync(to).sort(), [m.file, `${m.file}.ok`, m.helper!.file, `${m.helper!.file}.ok`].sort());
  // a file that is not a model stays
  assert.deepEqual(fs.readdirSync(from), ['someone-elses.txt']);
  await llm.moveTo(to);
  assert.equal(llm.status().dir, to);
  fs.rmSync(root, { recursive: true, force: true });
});
