// AI minutes with the real engine and a real model (not part of npm test: it needs llama-server
// and a model of up to 10 GB). DEX_LLAMA_SERVER names llama-server.exe; DEX_AI_GGUF names the model file
// (linked into the hub's models folder as if downloaded); DEX_AI_MODEL its id in llm.ts; DEX_AI_HELPER its draft head, if it has one.
// DEX_AI_PC_FOLDER instead of DEX_AI_GGUF: the hub runs nothing; the owner's app is the model PC (desktop's
// modelpc.ts) and takes the model's files from that folder, checked first.
// Prints the minutes, the decision drafts and how long it took.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { CalEvent, MeetRecap, MeetingInfo, RoomInfo } from '@dex/core';
import { EMBED_MODELS, LLM_MODELS } from '../src/llm.ts';
import { cleanups, me, office } from './office.ts';

const pcFolder = process.env.DEX_AI_PC_FOLDER;
const gguf = process.env.DEX_AI_GGUF!;
const id = process.env.DEX_AI_MODEL ?? 'qwen3-4b-2507';
assert.ok(process.env.DEX_LLAMA_SERVER && fs.existsSync(process.env.DEX_LLAMA_SERVER), 'DEX_LLAMA_SERVER');
assert.ok(pcFolder || gguf && fs.existsSync(gguf), 'DEX_AI_GGUF');
const m = LLM_MODELS.find((x) => x.id === id)!;

const o = await office();
const { priya, ravi, owner, dir } = o;
if (!pcFolder) {
  fs.mkdirSync(path.join(dir, 'models'), { recursive: true });
  fs.linkSync(gguf, path.join(dir, 'models', m.file));
  fs.writeFileSync(path.join(dir, 'models', `${m.file}.ok`), m.sha256);
  // the model's draft head (DEX_AI_HELPER), when it has one
  if (m.helper) {
    const h = process.env.DEX_AI_HELPER;
    assert.ok(h && fs.existsSync(h), 'DEX_AI_HELPER');
    try { fs.linkSync(h, path.join(dir, 'models', m.helper.file)); } catch { fs.copyFileSync(h, path.join(dir, 'models', m.helper.file)); }
    fs.writeFileSync(path.join(dir, 'models', `${m.helper.file}.ok`), m.helper.sha256);
  }
}
const embed = process.env.DEX_EMBED_GGUF;
if (embed) { const e = EMBED_MODELS[0]; fs.linkSync(embed, path.join(dir, 'models', e.file)); fs.writeFileSync(path.join(dir, 'models', `${e.file}.ok`), e.sha256); }
await owner.request('admin.policy.set', { aiModel: id, aiMinutes: true });
if (pcFolder) {
  const { modelPcHost } = await import('../../desktop/src/main/modelpc.ts');
  const host = modelPcHost({ request: (op, data) => owner.request(op, data as never) as never, dataDir: fs.mkdtempSync(path.join(dir, 'pc-')), log: (level, msg, extra) => console.log(level, msg, JSON.stringify(extra ?? {})) });
  cleanups.push(() => host.stop());
  owner.on('event', (name: string, data: unknown) => { host.event(name, data); });
  await owner.request('admin.ai.pc', { here: true });
  const until = async (what: string, ok: (s: Awaited<ReturnType<typeof ai>>) => boolean) => { for (let i = 0; i < 1200; i++) { const s = await ai(); if (ok(s)) return; await new Promise((r) => setTimeout(r, 500)); } throw new Error(`${what}: ${JSON.stringify(await ai())}`); };
  const ai = () => owner.request('admin.ai.get', {});
  await until('connected', (s) => !!s.pc?.online);
  await owner.request('admin.ai.folder', { dir: pcFolder });
  await until('folder', (s) => path.resolve(s.dir ?? '') === path.resolve(pcFolder));
  await o.hub.llm.download();
  await until('files checked', (s) => s.ready || !!s.error);
  console.log('MODEL PC', JSON.stringify((await ai()).pc), 'ready');
}
const st = await owner.request('admin.ai.get', {});
assert.equal(st.ready, true, JSON.stringify(st));

const said: Array<[string, string]> = [
  ['priya', 'Good morning everyone, can you all hear me?'],
  ['ravi', 'Yes, loud and clear.'],
  ['priya', "Let's start with the cooling water header. The hydraulic check showed it is undersized for the new pumps."],
  ['ravi', 'I think we should go from 8 inch to 10 inch schedule 40 on the header.'],
  ['priya', 'Agreed, we change the cooling water header to 10 inch schedule 40.'],
  ['priya', 'Ravi, please update the isometrics for the header by Friday.'],
  ['ravi', 'Sure, I will update them by Friday.'],
  ['ravi', 'Next is the pipe rack. Should we put the new fire water line on the north rack second tier?'],
  ['priya', 'No, the north rack is reserved for future expansion. Let us keep fire water on the south rack.'],
  ['ravi', 'Okay, south rack then.'],
  ['ravi', 'Who will talk to the client about the tie-in shutdown window?'],
  ['priya', "Let's leave that for next week. Thank you all."],
];
const start = Date.now() + 5 * 60_000;
const ev = await priya.request('cal.create', { title: 'Utilities review', startAt: start, endAt: start + 3600_000, attendees: [me(ravi)], online: true }) as CalEvent;
const mi = await priya.request('meet.event', { eventId: ev.id }) as MeetingInfo;
const room = (await priya.request('meet.join', { id: mi.id }) as { room: RoomInfo }).room;
await ravi.request('meet.join', { id: mi.id });
const live = (await priya.request('room.list') as RoomInfo[]).find((r) => r.id === room.id)!;
const raviDevice = live.participants.find((p) => p.userId === me(ravi))!.deviceId;
await priya.request('room.media', { roomId: room.id, muted: false, camera: false, screen: false, stt: true });
const t0 = Date.now() - 120_000;
await priya.request('room.heard', { roomId: room.id, lines: said.map(([w, text], i) => ({ ...(w === 'ravi' ? { deviceId: raviDevice } : {}), at: t0 + i * 8000, endAt: t0 + i * 8000 + 6000, text })) });
const began = Date.now();
await priya.request('room.end', { roomId: room.id });
let r: MeetRecap | null = null;
for (let i = 0; i < 5400; i++) {
  r = await priya.request('meet.recap', { occurrenceId: room.occurrenceId! }) as MeetRecap;
  if (r.aiState === 'done' || r.aiState === 'failed' || (r.aiState === 'off' && i > 5)) break;
  await new Promise((res) => setTimeout(res, 1000));
}
console.log('AI STATE', r!.aiState, 'after', Math.round((Date.now() - began) / 1000), 's');
console.log('MINUTES', JSON.stringify(r!.minutes, (k, v) => (k === 'at' || k === 'from' || k === 'to' ? undefined : v), 1));
if (embed) {
  const t1 = Date.now();
  let n = 0;
  for (let i = 0; i < 20; i++) { const k = await o.hub.graph.indexSome(); n += k; if (!k) break; }
  console.log('INDEXED', n, 'in', Date.now() - t1, 'ms');
  const g = await ravi.request('graph.ask', { q: 'pipe sizes for the pumps' });
  console.log('MEANING', JSON.stringify(g.meetings.map((m) => m.hits.map((h) => h.text))));
}
for (let i = 0; i < 120 && !(r!.decisionDrafts?.length); i++) { await new Promise((res) => setTimeout(res, 1000)); r = await priya.request('meet.recap', { occurrenceId: room.occurrenceId! }) as MeetRecap; }
console.log('VECTORS', (o.hub.store.db.prepare('SELECT kind, COUNT(*) AS n FROM graph_vec GROUP BY kind').all() as Array<{ kind: string; n: number }>).map((x) => `${x.kind}:${x.n}`).join(' '));
console.log('DECISIONS', JSON.stringify(r!.minutes?.decisions.map((d) => [d.text, d.status, d.proposedBy, d.approvedBy])));
console.log('DRAFTS', JSON.stringify(r!.decisionDrafts?.map((d) => ({ s: d.statement, st: d.status, p: d.proposedBy?.name, a: d.approvedBy?.name })), null, 1));
for (const c of cleanups.splice(0)) await c();
process.exit(0);
