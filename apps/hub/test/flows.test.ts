import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import type { Conversation, FileInfo, Flow, FlowGraph, FlowResult, FlowRun, Message } from '@dex/core';
import { lintGraph, resultOf } from '@dex/core';
import type { HubClient } from '@dex/core/client';
import type { Hub } from '../src/hub.ts';
import { office, me, send, nextEvent, nextClientId } from './office.ts';
import { buildPdf, drawingSheet } from './pdfs.ts';

function upload(hub: Hub, c: HubClient, name: string, data: Buffer, type = 'application/pdf'): Promise<FileInfo> {
  return new Promise((resolve, reject) => {
    const r = https.request({ host: '127.0.0.1', port: hub.port, method: 'POST', path: `/files?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`, rejectUnauthorized: false,
      headers: { authorization: `Bearer ${c.session!.fileToken}`, 'content-length': data.length } }, (res) => {
      let body = '';
      res.on('data', (x) => { body += x; });
      res.on('end', () => (res.statusCode === 200 ? resolve(JSON.parse(body)) : reject(new Error(body))));
    });
    r.on('error', reject);
    r.end(data);
  });
}

async function sendFile(hub: Hub, c: HubClient, convId: string, name: string, data: Buffer, body = ''): Promise<Message> {
  const f = await upload(hub, c, name, data);
  return c.request('msg.send', { convId, body, files: [f.id], clientId: nextClientId() });
}

type Run = Omit<FlowRun, 'outcome'> & { outcome: FlowResult; wire: FlowRun['outcome'] };
const runsOf = async (c: HubClient, id: string): Promise<Run[]> => (await c.request('flow.runs', { id })).map((r) => ({ ...r, outcome: resultOf(r), wire: r.outcome }));
const dmText = async (c: HubClient, fromId: string): Promise<string[]> => {
  const convs = await c.request('conv.list');
  const dm = convs.find((x: Conversation) => x.kind === 'direct' && x.members.includes(fromId));
  if (!dm) return [];
  const list = await c.request('msg.list', { convId: dm.id }) as { messages: Message[] } | Message[];
  const msgs = Array.isArray(list) ? list : list.messages;
  return msgs.map((m) => m.body);
};
const systemId = (hub: Hub) => hub.system.id;

async function department(owner: HubClient, name: string, people: HubClient[]): Promise<string> {
  const dep = await owner.request('admin.org.saveDepartment', { name });
  for (const p of people) await owner.request('admin.org.setProfile', { userId: me(p), departmentId: dep.id });
  return dep.id;
}

const pdfFile = (title: string[], rev: string, number: string) => buildPdf({ pages: [{ content: drawingSheet({ title, rev, number }), compress: true }], info: { Title: `${number}.dwg` } });

test('a PDF uploaded in a Space is read and the review group is told its title and revision', async () => {
  const { hub, owner, priya, ravi } = await office();
  const review = await department(owner, 'Document Review', [ravi]);
  const design = await priya.request('conv.create', { kind: 'space', name: 'Design', members: [me(ravi), me(owner)] });
  const graph: FlowGraph = {
    trigger: { id: 't1', kind: 'file.added', types: ['pdf'] },
    conditions: [],
    actions: [
      { id: 'a1', kind: 'extract' },
      { id: 'a2', kind: 'notify', to: [{ kind: 'group', id: review }], text: '{{author.name}} shared {{file.name}}: {{file.title}} (rev {{file.revision}}, {{file.number}})' },
    ],
  };
  const flow = await priya.request('flow.save', { convId: design.id, name: 'PDF review', graph });
  assert.equal(flow.version, 1);
  assert.equal(flow.canManage, true);
  // a spreadsheet is not a PDF: nothing runs
  await sendFile(hub, priya, design.id, 'MTO.xlsx', Buffer.from('not really a sheet'));
  const told = nextEvent<Message>(ravi, 'msg.new', (m) => m.authorId === systemId(hub));
  const msg = await sendFile(hub, priya, design.id, 'GA-101.pdf', pdfFile(['GENERAL ARRANGEMENT', 'PUMP HOUSE'], 'C', 'DDS-GA-101'));
  const note = await told;
  assert.match(note.body, /^Priya shared GA-101\.pdf: GENERAL ARRANGEMENT PUMP HOUSE \(rev C, DDS-GA-101\)/);
  assert.ok(note.body.includes(`dexconnect://message/${design.id}/${msg.id}`), 'the notification links to the message');
  await hub.flows.idle();
  const runs = await runsOf(priya, flow.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].outcome, 'ok');
  assert.equal(runs[0].event, 'Priya shared GA-101.pdf in Design');
  assert.deepEqual(runs[0].steps.map((s) => [s.kind, s.status]), [['extract', 'done'], ['notify', 'done']]);
  assert.match(runs[0].steps[0].note, /title “GENERAL ARRANGEMENT PUMP HOUSE”, revision C/);
  // the owner (not in the group) was not told
  assert.equal((await dmText(owner, systemId(hub))).filter((b) => b.includes('GA-101')).length, 0);
});

test('reactions, with an author filter, post into another Space; the post never triggers rules again', async () => {
  const { hub, owner, priya, ravi } = await office();
  const site = await owner.request('conv.create', { kind: 'space', name: 'Site', members: [me(priya), me(ravi)] });
  const log = await owner.request('conv.create', { kind: 'space', name: 'Approvals log', members: [me(priya)] });
  const approved = await owner.request('flow.save', { convId: site.id, name: 'Approved', graph: {
    trigger: { id: 't1', kind: 'reaction.added', emoji: '✅', by: [{ kind: 'user', id: me(priya) }] },
    conditions: [],
    actions: [{ id: 'a1', kind: 'post', convId: log.id, text: '{{actor.name}} approved “{{message.text}}” {{message.link}}' }],
  } });
  // a keyword rule in the log Space that would match the post's own words
  const echo = await owner.request('flow.save', { convId: log.id, name: 'Echo', graph: {
    trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'approved' },
    conditions: [],
    actions: [{ id: 'a1', kind: 'post', convId: null, text: 'Seen: {{message.text}}' }],
  } });
  const byRavi = await send(ravi, site.id, 'Valve list rev 2');
  await owner.request('msg.react', { messageId: byRavi.id, emoji: '✅', on: true });
  const byPriya = await send(priya, site.id, 'Pipe rack drawings issued');
  await owner.request('msg.react', { messageId: byPriya.id, emoji: '👍', on: true });
  const posted = nextEvent<Message>(priya, 'msg.new', (m) => m.convId === log.id);
  await owner.request('msg.react', { messageId: byPriya.id, emoji: '✅', on: true });
  const post = await posted;
  assert.equal(post.authorId, hub.flows.botId);
  assert.ok(post.body.startsWith('Vikram approved “Pipe rack drawings issued” dexconnect://message/'));
  await hub.flows.idle();
  assert.equal((await runsOf(owner, approved.id)).length, 1, 'only the ✅ on Priya\'s message ran');
  assert.equal((await runsOf(owner, echo.id)).length, 0, 'the posted message did not start the echo rule');
  // a person writing the same word does start it
  await send(priya, log.id, 'All approved now');
  await hub.flows.idle();
  assert.equal((await runsOf(owner, echo.id)).length, 1);
  assert.equal((await runsOf(owner, echo.id))[0].outcome, 'ok');
  await hub.flows.idle();
  // and its own "Seen:" post did not start it again
  assert.equal((await runsOf(owner, echo.id)).length, 1);
});

test('poll votes and form answers confirm a response: reminders and To dos on the Desk', async () => {
  const { hub, owner, priya, ravi } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Planning', members: [me(priya), me(ravi)] });
  const poll = await owner.request('poll.create', { convId: sp.id, question: 'Site visit on Friday?', options: ['Yes', 'No'], clientId: nextClientId() });
  const yes = await owner.request('flow.save', { convId: sp.id, name: 'Yes voters', graph: {
    trigger: { id: 't1', kind: 'response.confirmed', source: 'poll', choice: 'yes' },
    conditions: [],
    actions: [
      { id: 'a1', kind: 'task', mode: 'reminder', to: [{ kind: 'role', id: 'actor' }], text: 'Book transport ({{response.choice}})', dueInMinutes: 120 },
      { id: 'a2', kind: 'task', mode: 'todo', to: [{ kind: 'role', id: 'owner' }], text: '', dueInMinutes: 0 },
    ],
  } });
  await ravi.request('poll.vote', { messageId: poll.id, options: [1] });
  await priya.request('poll.vote', { messageId: poll.id, options: [0] });
  // voting again for the same choice does not count twice
  await priya.request('poll.vote', { messageId: poll.id, options: [0] });
  await hub.flows.idle();
  const runs = await runsOf(owner, yes.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].event, 'Priya voted “Yes” in Planning');
  const rem = await priya.request('remind.list');
  assert.equal(rem.length, 1);
  assert.equal(rem[0].text, 'Book transport (Yes)');
  assert.equal(rem[0].createdBy, me(owner));
  assert.equal(rem[0].message?.id, poll.id);
  assert.ok(Math.abs(rem[0].dueAt - (Date.now() + 120 * 60_000)) < 10_000);
  assert.equal((await ravi.request('remind.list')).length, 0);
  const saved = await owner.request('desk.saved');
  assert.deepEqual(saved.map((s) => [s.message.id, s.kind]), [[poll.id, 'todo']]);

  // forms: the choice is the first multiple-choice answer
  const form = await owner.request('form.create', { convId: sp.id, title: 'Leave request', fields: [{ label: 'Type', type: 'choice', options: ['Casual', 'Sick'], required: true }, { label: 'Days', type: 'number', required: false }], clientId: nextClientId() });
  const sick = await owner.request('flow.save', { convId: sp.id, name: 'Sick leave', graph: {
    trigger: { id: 't1', kind: 'response.confirmed', source: 'form', choice: 'Sick' },
    conditions: [],
    actions: [{ id: 'a1', kind: 'notify', to: [{ kind: 'role', id: 'owner' }], text: '{{actor.name}} asked for {{response.choice}} leave' }],
  } });
  const told = nextEvent<Message>(owner, 'msg.new', (m) => m.authorId === systemId(hub) && m.body.includes('leave'));
  await ravi.request('form.respond', { formId: form.form!.id, answers: { q1: 'Casual', q2: '1' } });
  await priya.request('form.respond', { formId: form.form!.id, answers: { q1: 'Sick', q2: '2' } });
  assert.match((await told).body, /^Priya asked for Sick leave/);
  await hub.flows.idle();
  assert.equal((await runsOf(owner, sick.id)).length, 1);
});

test('keywords and regular expressions: matched text and groups are variables; unsafe patterns are refused', async () => {
  const { hub, owner, priya } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Piping', members: [me(priya)] });
  const urgent = await owner.request('flow.save', { convId: sp.id, name: 'Urgent', graph: {
    trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'urgent, "stop work"' },
    conditions: [],
    actions: [{ id: 'a1', kind: 'notify', to: [{ kind: 'role', id: 'owner' }], text: '“{{match.text}}” from {{author.name}}: {{message.text}}' }],
  } });
  const tags = await owner.request('flow.save', { convId: sp.id, name: 'Line numbers', graph: {
    trigger: { id: 't1', kind: 'message.matched', mode: 'regex', pattern: '\\b(\\d{1,2})"-([A-Z]{1,3})-(\\d{3,5})\\b' },
    conditions: [],
    actions: [{ id: 'a1', kind: 'post', convId: null, text: 'Line {{match.3}} ({{match.1}} inch, service {{match.2}})' }],
  } });
  await send(priya, sp.id, 'Is this urgently needed?'); // not the whole word
  const told = nextEvent<Message>(owner, 'msg.new', (m) => m.authorId === systemId(hub));
  await send(priya, sp.id, 'Please STOP WORK on area 3');
  assert.match((await told).body, /^“STOP WORK” from Priya: Please STOP WORK on area 3/);
  const posted = nextEvent<Message>(priya, 'msg.new', (m) => m.authorId === hub.flows.botId);
  await send(priya, sp.id, 'Check 6"-P-10234 before Friday');
  assert.equal((await posted).body, 'Line 10234 (6 inch, service P)');
  await hub.flows.idle();
  assert.equal((await runsOf(owner, urgent.id)).length, 1);
  assert.equal((await runsOf(owner, tags.id)).length, 1);
  for (const pattern of ['(a+)+$', '(x|xy)*z', '(\\w+)\\1', '(?<=a)b', 'a'.repeat(201)]) {
    await assert.rejects(owner.request('flow.save', { convId: sp.id, name: 'Bad', graph: { trigger: { id: 't1', kind: 'message.matched', mode: 'regex', pattern }, conditions: [], actions: [{ id: 'a1', kind: 'tag', tag: 'x1' }] } }), /pattern|Back-references|Look-ahead|repeated group/i, pattern);
  }
});

test('mentions of a person or a group tag the message; the tag is found by search and survives an edit', async () => {
  const { hub, owner, priya, ravi } = await office();
  const qa = await department(owner, 'Quality', [ravi]);
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Civil', members: [me(priya), me(ravi)] });
  const flow = await owner.request('flow.save', { convId: sp.id, name: 'QA mentions', graph: {
    trigger: { id: 't1', kind: 'message.mentioned', targets: [{ kind: 'group', id: qa }] },
    conditions: [],
    actions: [{ id: 'a1', kind: 'tag', tag: '#qa-check' }],
  } });
  await send(priya, sp.id, `<@${me(owner)}> please look`); // not in the group
  const m = await send(priya, sp.id, `<@${me(ravi)}> concrete cube results attached`);
  await hub.flows.idle();
  const runs = await runsOf(owner, flow.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].steps[0].note, 'Tagged #qa-check.');
  const found = await priya.request('search', { q: '#qa-check' });
  assert.deepEqual(found.messages.map((x) => x.message.id), [m.id]);
  await priya.request('msg.edit', { messageId: m.id, body: `<@${me(ravi)}> concrete cube results attached (7 day)` });
  assert.deepEqual((await priya.request('search', { q: '#qa-check' })).messages.map((x) => x.message.id), [m.id]);
  assert.ok((await priya.request('tags.top', {})).some((t) => t.tag === 'qa-check'));
});

test('conditions: who did it, office hours and the file name', async () => {
  const { hub, owner, priya, ravi } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Drawings', members: [me(priya), me(ravi)] });
  const now = new Date();
  const hh = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const inHour = { id: 'c2', kind: 'time' as const, days: [0, 1, 2, 3, 4, 5, 6], from: hh(new Date(now.getTime() - 3600_000)), to: hh(new Date(now.getTime() + 3600_000)) };
  const flow = await owner.request('flow.save', { convId: sp.id, name: 'GA sheets from Priya', graph: {
    trigger: { id: 't1', kind: 'file.added' },
    conditions: [
      { id: 'c1', kind: 'author', people: [{ kind: 'user', id: me(priya) }] },
      inHour,
      { id: 'c3', kind: 'file', types: ['pdf'], namePattern: 'GA-*' },
    ],
    actions: [{ id: 'a1', kind: 'tag', tag: 'ga' }],
  } });
  await sendFile(hub, ravi, sp.id, 'GA-200.pdf', pdfFile(['X'], 'A', 'GA-200')); // wrong person
  await sendFile(hub, priya, sp.id, 'PID-300.pdf', pdfFile(['X'], 'A', 'PID-300')); // wrong name
  await sendFile(hub, priya, sp.id, 'GA-301.pdf', pdfFile(['X'], 'A', 'GA-301'));
  await hub.flows.idle();
  const seen = await runsOf(owner, flow.id);
  assert.equal(seen.filter((r) => r.outcome === 'ok').length, 1);
  // a condition that did not hold is logged as skipped, with the reason; nothing was done
  assert.ok(seen.some((r) => r.outcome === 'skipped' && r.steps.length === 0 && /Ravi is not one of the people/.test(r.error ?? '')));
  // leaving people out, and hours that are not now
  const later = { ...inHour, from: hh(new Date(now.getTime() + 2 * 3600_000)), to: hh(new Date(now.getTime() + 3 * 3600_000)) };
  await owner.request('flow.save', { id: flow.id, convId: sp.id, name: flow.name, version: flow.version, graph: { ...flow.graph, conditions: [{ id: 'c1', kind: 'author', people: [{ kind: 'user', id: me(priya) }], exclude: true }] } });
  await sendFile(hub, ravi, sp.id, 'GA-302.pdf', pdfFile(['X'], 'A', 'GA-302'));
  await hub.flows.idle();
  assert.equal((await runsOf(owner, flow.id)).filter((r) => r.outcome === 'ok').length, 2);
  await owner.request('flow.save', { id: flow.id, convId: sp.id, name: flow.name, graph: { ...flow.graph, conditions: [later] } });
  await sendFile(hub, ravi, sp.id, 'GA-303.pdf', pdfFile(['X'], 'A', 'GA-303'));
  await hub.flows.idle();
  assert.equal((await runsOf(owner, flow.id)).filter((r) => r.outcome === 'ok').length, 2);
  // the same window marked "outside" runs now
  await owner.request('flow.save', { id: flow.id, convId: sp.id, name: flow.name, graph: { ...flow.graph, conditions: [{ ...later, outside: true }] } });
  await sendFile(hub, ravi, sp.id, 'GA-304.pdf', pdfFile(['X'], 'A', 'GA-304'));
  await hub.flows.idle();
  assert.equal((await runsOf(owner, flow.id)).filter((r) => r.outcome === 'ok').length, 3);
  // office-wide rules watch every Space, with a conversation condition
  const other = await owner.request('conv.create', { kind: 'space', name: 'Structural', members: [me(priya)] });
  const officeRule = await owner.request('flow.save', { convId: null, name: 'Structural PDFs', graph: {
    trigger: { id: 't1', kind: 'file.added', types: ['pdf'] }, conditions: [{ id: 'c1', kind: 'conversation', convIds: [other.id] }], actions: [{ id: 'a1', kind: 'tag', tag: 'structural' }],
  } });
  await sendFile(hub, priya, sp.id, 'A.pdf', pdfFile(['X'], 'A', 'A-1'));
  await sendFile(hub, priya, other.id, 'B.pdf', pdfFile(['X'], 'A', 'B-1'));
  await hub.flows.idle();
  const runs = await runsOf(owner, officeRule.id);
  assert.deepEqual(runs.filter((r) => r.outcome === 'ok').map((r) => r.event), ['Priya shared B.pdf in Structural']);
});

test('webhooks: office-network addresses are refused until an administrator allows them; replies feed later steps', async () => {
  const { hub, owner, priya } = await office();
  const got: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { got.push({ headers: req.headers, body }); res.writeHead(201, { 'content-type': 'text/plain' }); res.end('ticket DDS-77'); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  try {
    const sp = await owner.request('conv.create', { kind: 'space', name: 'Hopper', members: [me(priya)] });
    const flow = await owner.request('flow.save', { convId: sp.id, name: 'Raise a ticket', graph: {
      trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'ticket' },
      conditions: [],
      actions: [
        { id: 'a1', kind: 'webhook', url: `http://127.0.0.1:${port}/hooks/new`, body: '{"title": "{{message.text}}", "by": "{{author.name}}"}' },
        { id: 'a2', kind: 'post', convId: null, text: 'Raised: {{webhook.reply}} ({{webhook.status}})' },
      ],
    } });
    await send(priya, sp.id, 'Please raise a ticket for the "pump" alarm');
    await hub.flows.idle();
    let runs = await runsOf(owner, flow.id);
    assert.equal(runs[0].outcome, 'failed');
    assert.match(runs[0].error ?? '', /office network/);
    assert.deepEqual(runs[0].steps.map((s) => s.status), ['failed', 'skipped']);
    assert.equal(got.length, 0, 'nothing reached the office server');
    await assert.rejects(priya.request('admin.flows.settings', { allowLan: true }), /administrators/);
    assert.deepEqual(await owner.request('admin.flows.settings', { allowLan: true }), { allowLan: true });
    const posted = nextEvent<Message>(priya, 'msg.new', (m) => m.authorId === hub.flows.botId);
    await send(priya, sp.id, 'Another ticket: "valve" leak');
    assert.equal((await posted).body, 'Raised: ticket DDS-77 (201)');
    assert.equal(got.length, 1);
    assert.deepEqual(JSON.parse(got[0].body), { title: 'Another ticket: "valve" leak', by: 'Priya' });
    assert.equal(got[0].headers['content-type'], 'application/json');
    assert.equal(got[0].headers['x-dex-rule'], flow.id);
    await hub.flows.idle();
    runs = await runsOf(owner, flow.id);
    assert.equal(runs[0].outcome, 'ok');
    assert.ok(hub.store.auditTrail(50).some((a) => a.action === 'flow.settings'));
  } finally {
    server.close();
  }
});

test('a rule runs at most 30 times a minute and says once that it was held back', async () => {
  const { hub, owner } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Busy', members: [] });
  const flow = await owner.request('flow.save', { convId: sp.id, name: 'Every message', graph: {
    trigger: { id: 't1', kind: 'message.matched', mode: 'regex', pattern: '.' }, conditions: [], actions: [{ id: 'a1', kind: 'tag', tag: 'seen' }],
  } });
  for (let i = 0; i < 36; i++) await send(owner, sp.id, `message ${i}`);
  await hub.flows.idle();
  const runs = await runsOf(owner, flow.id);
  assert.equal(runs.filter((r) => r.outcome === 'ok').length, 30);
  const held = runs.filter((r) => r.outcome === 'limited');
  assert.equal(held.length, 1);
  assert.match(held[0].error ?? '', /30 times in the last minute/);
});

test('the run log keeps the last 50 runs', async () => {
  const { hub, owner } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Log', members: [] });
  const flow = await owner.request('flow.save', { convId: sp.id, name: 'Count', graph: {
    trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'count' }, conditions: [], actions: [{ id: 'a1', kind: 'tag', tag: 'counted' }],
  } });
  // spread over "minutes" so the rate limit does not hold them back
  let clock = Date.now();
  (hub.flows as unknown as { d: { now: () => number } }).d.now = () => clock;
  for (let i = 0; i < 55; i++) { clock += 3000; await send(owner, sp.id, `count ${i}`); await hub.flows.idle(); }
  const runs = await runsOf(owner, flow.id);
  assert.equal(runs.length, 50);
  assert.ok(runs.every((r) => r.outcome === 'ok'));
});

test('permissions: who may see and change automations, versions, and the audit trail', async () => {
  const { hub, owner, priya, ravi, join } = await office();
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Mechanical', members: [me(ravi)] });
  const graph: FlowGraph = { trigger: { id: 't1', kind: 'file.added', types: ['dwg'] }, conditions: [], actions: [{ id: 'a1', kind: 'tag', tag: 'cad' }] };
  // a member who did not start the Space cannot add rules
  await assert.rejects(ravi.request('flow.save', { convId: sp.id, name: 'Mine', graph }), /started this conversation, its moderators or an administrator/);
  const flow = await priya.request('flow.save', { convId: sp.id, name: 'CAD files', graph });
  // members see the rules (but cannot change them); people outside cannot see them
  const seen = await ravi.request('flow.list', { convId: sp.id });
  assert.deepEqual(seen.map((f: Flow) => [f.id, f.canManage]), [[flow.id, false]]);
  await assert.rejects(ravi.request('flow.enable', { id: flow.id, enabled: false }), /cannot change/);
  await assert.rejects(ravi.request('flow.delete', { id: flow.id }), /cannot remove/);
  const outsider = (await join('anil')).c;
  await assert.rejects(owner.request('flow.list', { convId: sp.id }), /not found/);
  // a moderator can
  await priya.request('conv.settings', { convId: sp.id, moderators: [me(ravi)] });
  const disabled = await ravi.request('flow.enable', { id: flow.id, enabled: false });
  assert.equal(disabled.enabled, false);
  // two people editing: the second save with an old version is refused
  const v2 = await priya.request('flow.save', { id: flow.id, convId: sp.id, name: 'CAD drawings', version: 1, graph });
  assert.equal(v2.version, 2);
  await assert.rejects(ravi.request('flow.save', { id: flow.id, convId: sp.id, name: 'Old copy', version: 1, graph }), /changed this rule since you opened it/);
  // office-wide rules are for administrators
  await assert.rejects(priya.request('flow.save', { convId: null, name: 'Everywhere', graph }), /administrators/);
  await assert.rejects(priya.request('flow.list', { scope: 'office' }), /administrators/);
  const officeRule = await owner.request('flow.save', { convId: null, name: 'Everywhere', graph });
  assert.deepEqual((await owner.request('flow.list', { scope: 'office' })).map((f: Flow) => f.id), [officeRule.id]);
  // administrators oversee every rule, but change only those in conversations they are in
  const all = await owner.request('flow.list', { scope: 'all' });
  assert.deepEqual(all.map((f: Flow) => [f.name, f.convName, f.canManage]), [['Everywhere', null, true], ['CAD drawings', 'Mechanical', false]]);
  await assert.rejects(owner.request('flow.enable', { id: flow.id, enabled: true }), /cannot change/);
  // posting needs a Space the editor is in
  const secret = await owner.request('conv.create', { kind: 'space', name: 'Board', private: true, members: [] });
  await assert.rejects(priya.request('flow.save', { convId: sp.id, name: 'Leak', graph: { ...graph, actions: [{ id: 'a1', kind: 'post', convId: secret.id, text: 'x' }] } }), /Space you are in/);
  // people and groups must exist
  await assert.rejects(priya.request('flow.save', { convId: sp.id, name: 'Ghost', graph: { ...graph, actions: [{ id: 'a1', kind: 'notify', to: [{ kind: 'user', id: '01HZZZZZZZZZZZZZZZZZZZZZZZ' }], text: 'x' }] } }), /not in the Directory/);
  void outsider;
  await priya.request('flow.delete', { id: flow.id });
  assert.equal((await ravi.request('flow.list', { convId: sp.id })).length, 0);
  const actions = hub.store.auditTrail(100).filter((a) => a.action.startsWith('flow.')).map((a) => a.action).sort();
  assert.deepEqual(actions, ['flow.created', 'flow.created', 'flow.deleted', 'flow.disabled', 'flow.updated']);
});

test('a rule stops acting once its owner leaves the conversation', async () => {
  const { hub, owner, priya, ravi } = await office();
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Tender', members: [me(ravi), me(owner)] });
  const flow = await priya.request('flow.save', { convId: sp.id, name: 'Copy to me', graph: {
    trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'price' }, conditions: [], actions: [{ id: 'a1', kind: 'notify', to: [{ kind: 'role', id: 'owner' }], text: '{{message.text}}' }],
  } });
  await send(ravi, sp.id, 'The price is 4.2 crore');
  await hub.flows.idle();
  assert.equal((await runsOf(owner, flow.id))[0].outcome, 'ok');
  await priya.request('conv.leave', { convId: sp.id });
  await send(ravi, sp.id, 'Revised price: 3.9 crore');
  await hub.flows.idle();
  const runs = await runsOf(owner, flow.id);
  assert.equal(runs[0].outcome, 'failed');
  assert.match(runs[0].error ?? '', /no longer in this conversation/);
  assert.deepEqual(runs[0].steps, []);
  assert.equal((await dmText(priya, systemId(hub))).filter((b) => b.includes('3.9')).length, 0, 'nothing reached her after she left');
  // an administrator who is in the Space takes it over by saving it
  const taken = await owner.request('flow.save', { id: flow.id, convId: sp.id, name: flow.name, graph: flow.graph, version: flow.version });
  assert.equal(taken.ownerId, me(owner));
  await send(ravi, sp.id, 'Final price: 3.8 crore');
  await hub.flows.idle();
  assert.equal((await runsOf(owner, flow.id))[0].outcome, 'ok');
});

test('a test run shows what would happen with a real message or a made-up one, and does nothing', async () => {
  const { hub, owner, priya } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Review', members: [me(priya)] });
  const graph: FlowGraph = {
    trigger: { id: 't1', kind: 'file.added', types: ['pdf'] },
    conditions: [],
    actions: [
      { id: 'a1', kind: 'extract' },
      { id: 'a2', kind: 'notify', to: [{ kind: 'user', id: me(priya) }], text: 'Check {{file.title}} rev {{file.revision}}' },
      { id: 'a3', kind: 'tag', tag: 'review' },
    ],
  };
  const m = await sendFile(hub, priya, sp.id, 'PID-12.pdf', pdfFile(['PIPING AND INSTRUMENT', 'DIAGRAM UNIT 12'], 'B', 'PID-12'));
  const real = await owner.request('flow.test', { convId: sp.id, graph, sample: { messageId: m.id } });
  assert.equal(real.matched, true);
  assert.deepEqual(real.steps.map((s) => s.status), ['would', 'would', 'would']);
  assert.equal(real.variables['file.title'], 'PIPING AND INSTRUMENT DIAGRAM UNIT 12');
  assert.equal(real.variables['file.revision'], 'B');
  assert.match(real.steps[1].note, /^Would tell Priya: “Check PIPING AND INSTRUMENT DIAGRAM UNIT 12 rev B/);
  const made = await owner.request('flow.test', { convId: sp.id, graph, sample: { fileName: 'GA-9.pdf' } });
  assert.equal(made.matched, true);
  // a typed sample has no file behind it: nothing is made up for its title block, and the steps that need it say so
  assert.deepEqual(made.steps.map((s) => s.status), ['empty', 'skipped', 'would']);
  assert.match(made.steps[0].note, /^Not read: GA-9\.pdf is a typed sample, not a file\./);
  assert.match(made.steps[1].note, /^Not shown: it uses \{\{file\.title\}\}, which only a real file gives\./);
  assert.ok(!made.variables['file.title'] && !JSON.stringify(made).includes('from GA-9.pdf'));
  const miss = await owner.request('flow.test', { convId: sp.id, graph, sample: { fileName: 'notes.txt' } });
  assert.equal(miss.matched, false);
  assert.match(miss.reason ?? '', /\.pdf/);
  // nothing was sent or tagged
  assert.equal((await dmText(priya, systemId(hub))).filter((b) => b.includes('Check')).length, 0);
  assert.equal((await priya.request('search', { q: '#review' })).messages.length, 0);
});

test('Direct conversations: their own rules can be made by whoever started them, and rules never post into them', async () => {
  const { hub, owner, priya } = await office();
  const dm = await owner.request('conv.create', { kind: 'direct', members: [me(priya)] }) as Conversation;
  await assert.rejects(owner.request('flow.save', { convId: dm.id, name: 'Echo', graph: { trigger: { id: 't1', kind: 'file.added' }, conditions: [], actions: [{ id: 'a1', kind: 'post', convId: null, text: 'x' }] } }), /post only in Spaces/);
  const flow = await owner.request('flow.save', { convId: dm.id, name: 'Files', graph: { trigger: { id: 't1', kind: 'file.added' }, conditions: [], actions: [{ id: 'a1', kind: 'notify', to: [{ kind: 'role', id: 'owner' }], text: '{{file.name}} arrived' }] } });
  await sendFile(hub, priya, dm.id, 'photo.pdf', pdfFile(['X'], 'A', 'X-1'));
  await hub.flows.idle();
  assert.equal((await runsOf(owner, flow.id))[0].outcome, 'ok');
  // office-wide rules do not see Direct conversations
  const officeRule = await owner.request('flow.save', { convId: null, name: 'All files', graph: { trigger: { id: 't1', kind: 'file.added' }, conditions: [], actions: [{ id: 'a1', kind: 'tag', tag: 'file' }] } });
  await sendFile(hub, priya, dm.id, 'second.pdf', pdfFile(['X'], 'A', 'X-2'));
  await hub.flows.idle();
  assert.equal((await runsOf(owner, officeRule.id)).length, 0);
});

// ------------------------------------------------------------------ every run leaves something to see
const reviewRule: FlowGraph = { trigger: { id: 't1', kind: 'file.added', types: ['pdf'] }, conditions: [], actions: [{ id: 'a1', kind: 'extract' }, { id: 'a2', kind: 'tag', tag: 'review' }] };
const ranOn = (c: HubClient, name: string) => nextEvent<Message>(c, 'msg.updated', (m) => m.files[0]?.name === name && !!m.auto?.runs.length);

test('PDF → read title block → tag: the message shows the tag and the rule that ran, to everyone', async () => {
  const { hub, owner, priya, ravi } = await office();
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Iso extraction', members: [me(ravi), me(owner)] });
  await priya.request('flow.save', { convId: sp.id, name: 'Older rule', enabled: false, graph: { ...reviewRule, actions: [{ id: 'a1', kind: 'tag', tag: 'old' }] } });
  const flow = await priya.request('flow.save', { convId: sp.id, name: 'Review PDFs', graph: reviewRule });
  const shown = ranOn(ravi, 'GA-101.pdf');
  const msg = await sendFile(hub, priya, sp.id, 'GA-101.pdf', pdfFile(['GENERAL ARRANGEMENT'], 'C', 'DDS-GA-101'));
  const seen = await shown;
  assert.equal(seen.id, msg.id);
  assert.deepEqual(seen.auto?.tags, ['review']);
  assert.deepEqual(seen.auto?.runs.map((r) => [r.flowId, r.sheet, r.name, r.outcome]), [[flow.id, 'A-02', 'Review PDFs', 'ok']]);
  assert.match((await runsOf(priya, flow.id))[0].steps.map((s) => s.note).join(' '), /title “GENERAL ARRANGEMENT”, revision C, number DDS-GA-101\. Tagged #review\./);
  assert.equal(seen.auto!.runs[0].did, 'Title block read · Tagged #review');
  // two rules in one conversation never share a name
  await assert.rejects(priya.request('flow.save', { convId: sp.id, name: 'review pdfs', graph: reviewRule }), /Another rule here is already called “review pdfs”/);
  await hub.flows.idle();
  assert.equal((await runsOf(priya, flow.id))[0].outcome, 'ok');
  // anyone who opens the conversation later sees it too, and a plain success tells the owner nothing
  const list = await ravi.request('msg.list', { convId: sp.id }) as { messages: Message[] } | Message[];
  assert.deepEqual((Array.isArray(list) ? list : list.messages).find((m) => m.id === msg.id)?.auto?.tags, ['review']);
  assert.equal((await dmText(priya, systemId(hub))).filter((b) => b.includes('Review PDFs')).length, 0);
});

test('a scanned PDF, and a PDF with no labelled title block, run as "nothing found": never a plain success, never a file name as the title', async () => {
  const { hub, owner, priya, ravi } = await office();
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Iso extraction', members: [me(ravi), me(owner)] });
  const flow = await priya.request('flow.save', { convId: sp.id, name: 'Review PDFs', graph: reviewRule });
  const scan = buildPdf({ pages: [{ content: 'q 500 0 0 700 0 0 cm /Im0 Do Q' }], info: { Title: 'scan0001' } });
  const shown = ranOn(ravi, 'P12513-scan.pdf');
  await sendFile(hub, priya, sp.id, 'P12513-scan.pdf', scan);
  const seen = await shown;
  assert.deepEqual(seen.auto?.tags, ['review'], 'the tag step still ran');
  assert.equal(seen.auto?.runs[0].outcome, 'partial');
  assert.match((await runsOf(priya, flow.id))[0].steps[0].note, /Could not read P12513-scan\.pdf: it has no text layer/);
  assert.equal(seen.auto!.runs[0].did, 'No text layer, title block not read · Tagged #review');
  // text, but nothing under a title-block label: the plotted file's name in the metadata is not a title
  const bare = buildPdf({ pages: [{ content: 'BT /F1 9 Tf 1 0 0 1 50 500 Tm (HAIL AND GHASHA DEVELOPMENT PROJECT) Tj ET' }], info: { Title: 'MM5162-868-PA.sha' } });
  await sendFile(hub, priya, sp.id, 'MM5162-868-PA.pdf', bare);
  await hub.flows.idle();
  const runs = await runsOf(priya, flow.id);
  assert.deepEqual(runs.map((r) => r.outcome), ['partial', 'partial']);
  assert.deepEqual(runs[0].steps.map((s) => [s.kind, s.status]), [['extract', 'empty'], ['tag', 'done']]);
  assert.match(runs[0].steps[0].note, /found no labelled title, revision or drawing number/);
  assert.ok(!JSON.stringify(runs).includes('.sha'), 'the embedded file name is never reported');
  // the rule's owner is told, with the reason and a link to the message; nobody else is
  const told = (await dmText(priya, systemId(hub))).filter((b) => b.includes('Automation “Review PDFs” ran, but '));
  assert.equal(told.length, 2);
  // each says what happened, not one sentence for every cause
  assert.deepEqual(told.map((b) => /ran, but ([a-z ]+)\*\*/.exec(b)![1]).sort(), ['could not read the file', 'found no title block']);
  assert.ok(told.some((b) => /Step 1 \(Read the PDF title block\): Could not read P12513-scan\.pdf/.test(b) && b.includes('The other steps still ran: Tagged #review.') && b.includes('dexconnect://message/')));
  assert.equal((await dmText(ravi, systemId(hub))).length, 0);
});

test('a failed run shows on the message and tells the owner why; a held condition is logged as skipped', async () => {
  const { hub, owner, priya, ravi } = await office();
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Iso extraction', members: [me(ravi), me(owner)] });
  const flow = await priya.request('flow.save', { convId: sp.id, name: 'Any file', graph: { ...reviewRule, trigger: { id: 't1', kind: 'file.added' } } });
  const shown = ranOn(ravi, 'MTO.xlsx');
  await sendFile(hub, priya, sp.id, 'MTO.xlsx', Buffer.from('a sheet'));
  const seen = await shown;
  assert.deepEqual(seen.auto?.tags, [], 'the step after the failure did not run');
  assert.deepEqual(seen.auto?.runs.map((r) => [r.outcome, r.did]), [['failed', 'Read the PDF title block failed']]);
  await hub.flows.idle();
  const run = (await runsOf(priya, flow.id))[0];
  assert.deepEqual([run.outcome, run.error, run.steps.map((s) => s.status).join()], ['failed', 'That file is not a PDF.', 'failed,skipped']);
  assert.ok((await dmText(priya, systemId(hub))).some((b) => b.includes('Automation “Any file” failed') && b.includes('Step 1 (Read the PDF title block): That file is not a PDF.')));
  // an office-wide rule held to one Space: elsewhere it is skipped, and the message carries no mark
  const other = await owner.request('conv.create', { kind: 'space', name: 'Site', members: [me(priya)] });
  const wide = await owner.request('flow.save', { convId: null, name: 'Urgent', graph: { trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'urgent' }, conditions: [{ id: 'c1', kind: 'conversation', convIds: [sp.id] }], actions: [{ id: 'a1', kind: 'tag', tag: 'urgent' }] } });
  const away = await send(priya, other.id, 'urgent: crane booking');
  const here = await send(priya, sp.id, 'urgent: weld map');
  await hub.flows.idle();
  const runs = await runsOf(owner, wide.id);
  assert.deepEqual(runs.map((r) => [r.outcome, r.messageId]), [['ok', here.id]], 'what happens in a Space the rule does not watch is not logged');
  const msgs = async (convId: string) => { const l = await priya.request('msg.list', { convId }) as { messages: Message[] } | Message[]; return Array.isArray(l) ? l : l.messages; };
  assert.equal((await msgs(other.id)).find((m) => m.id === away.id)?.auto ?? null, null);
  assert.deepEqual((await msgs(sp.id)).find((m) => m.id === here.id)?.auto?.runs.map((r) => [r.sheet, r.outcome, r.name]), [[null, 'ok', null]], 'an office-wide rule\'s name is not shown to people who are not administrators');
  assert.equal((await owner.request('msg.get', { messageId: here.id })).auto?.runs[0].name, 'Urgent');
});

test('a rule that could not work is not saved or turned on', async () => {
  const { hub, priya, ravi } = await office();
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Design', members: [me(ravi)] });
  const pdf = { id: 't1', kind: 'file.added', types: ['pdf'] } as const;
  const note = (text: string) => ({ id: 'n1', kind: 'notify', to: [{ kind: 'role', id: 'owner' }], text } as const);
  const save = (graph: unknown, extra: Record<string, unknown> = {}) => priya.request('flow.save', { convId: sp.id, name: 'Rule', graph: graph as FlowGraph, ...extra });
  await assert.rejects(save({ trigger: pdf, conditions: [], actions: [note('See {{file.titel}}')] }), /Step 1 \(Notify people\): Nothing gives \{\{file\.titel\}\} in this rule/);
  await assert.rejects(save({ trigger: pdf, conditions: [], actions: [note('Title {{file.title}}')] }), /\{\{file\.title\}\} is empty unless a “Read the PDF title block” step comes before this one/);
  await assert.rejects(save({ trigger: pdf, conditions: [], actions: [note('Title {{file.title}}'), { id: 'a2', kind: 'extract' }] }), /\{\{file\.title\}\} comes from step 2, which runs after this one/);
  await assert.rejects(save({ trigger: { id: 't1', kind: 'file.added', types: ['dwg'] }, conditions: [], actions: [{ id: 'a1', kind: 'extract' }, note('{{file.title}}')] }), /Step 1 \(Read the PDF title block\): This step reads PDFs, but the rule only runs for \.dwg files/);
  // the fields each part needs
  for (const [actions, why] of [
    [[{ id: 'a1', kind: 'tag', tag: '' }], /Tag: a tag starts with a letter/], [[{ id: 'a1', kind: 'notify', to: [], text: 'x' }], /Notify: choose at least one person or group/],
    [[{ id: 'a1', kind: 'notify', to: [{ kind: 'role', id: 'owner' }], text: ' ' }], /Notify: write the message/], [[{ id: 'a1', kind: 'post', convId: null, text: '' }], /Post: write the message/],
    [[{ id: 'a1', kind: 'task', mode: 'reminder', to: [], text: 'x', dueInMinutes: 5 }], /Task: choose at least one person or group/], [[{ id: 'a1', kind: 'webhook', url: '', body: '' }], /Webhook: enter the full address/], [[], /Add at least one step/],
  ] as Array<[unknown[], RegExp]>) await assert.rejects(save({ trigger: pdf, conditions: [], actions }), why);
  await assert.rejects(save({ trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: '' }, conditions: [], actions: [{ id: 'a1', kind: 'tag', tag: 'ok' }] }), /write the words to look for/);
  await assert.rejects(save({ trigger: { id: 't1', kind: 'message.mentioned', targets: [] }, conditions: [], actions: [{ id: 'a1', kind: 'tag', tag: 'ok' }] }), /Mention: choose at least one person or group/);
  await assert.rejects(save({ trigger: pdf, conditions: [{ id: 'c1', kind: 'file' }], actions: [{ id: 'a1', kind: 'tag', tag: 'ok' }] }), /File: choose file types or a name pattern/);
  // a rule stored before these checks cannot be turned on until it is fixed
  const off = await save({ trigger: pdf, conditions: [], actions: [note('{{file.name}}')] }, { enabled: false });
  hub.store.db.prepare('UPDATE flows SET graph = ? WHERE id = ?').run(JSON.stringify({ trigger: pdf, conditions: [], actions: [note('{{file.title}}')] }), off.id);
  await assert.rejects(priya.request('flow.enable', { id: off.id, enabled: true }), /is empty unless a “Read the PDF title block” step/);
  assert.equal((await priya.request('flow.list', { convId: sp.id }))[0].enabled, false);
});

// ------------------------------------------------------------------ the whole matrix: every trigger and every step leaves its mark
const autoOf = async (c: HubClient, id: string) => (await c.request('msg.get', { messageId: id })).auto ?? null;
const tagStep = (tag: string) => [{ id: 'a1', kind: 'tag', tag }] as FlowGraph['actions'];

test('every trigger marks the message it was about, for every member', async () => {
  const { hub, owner, priya, ravi } = await office();
  const qa = await department(owner, 'Quality', [ravi]);
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Matrix', members: [me(priya), me(ravi)] });
  const rule = (name: string, trigger: FlowGraph['trigger'], tag: string) => owner.request('flow.save', { convId: sp.id, name, graph: { trigger, conditions: [], actions: tagStep(tag) } });
  await rule('File', { id: 't1', kind: 'file.added', types: ['dwg'], namePattern: 'GA-*' }, 'cad');
  await rule('Tick', { id: 't1', kind: 'reaction.added', emoji: '✅' }, 'approved');
  await rule('Poll', { id: 't1', kind: 'response.confirmed', source: 'poll', choice: 'Yes' }, 'yes');
  await rule('Form', { id: 't1', kind: 'response.confirmed', source: 'form' }, 'answered');
  await rule('Words', { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'stop work, hold' }, 'stop');
  await rule('Pattern', { id: 't1', kind: 'message.matched', mode: 'regex', pattern: 'NCR-(\\d+)' }, 'ncr');
  await rule('Mention', { id: 't1', kind: 'message.mentioned', targets: [{ kind: 'group', id: qa }] }, 'qa');

  const file = await sendFile(hub, priya, sp.id, 'GA-7.dwg', Buffer.from('dwg'));
  const other = await sendFile(hub, priya, sp.id, 'PID-7.dwg', Buffer.from('dwg'));
  const plain = await send(priya, sp.id, 'Inspection booked');
  await ravi.request('msg.react', { messageId: plain.id, emoji: '👍', on: true });
  await ravi.request('msg.react', { messageId: plain.id, emoji: '✅', on: true });
  const poll = await owner.request('poll.create', { convId: sp.id, question: 'Pour today?', options: ['Yes', 'No'], clientId: nextClientId() });
  await ravi.request('poll.vote', { messageId: poll.id, options: [1] });
  const form = await owner.request('form.create', { convId: sp.id, title: 'Gate pass', fields: [{ label: 'Type', type: 'choice', options: ['Day', 'Night'], required: true }], clientId: nextClientId() });
  await ravi.request('form.respond', { formId: form.form!.id, answers: { q1: 'Night' } });
  const words = await send(priya, sp.id, 'Please STOP WORK at grid C');
  const near = await send(priya, sp.id, 'The household store is open'); // "hold" only as part of a word
  const ncr = await send(priya, sp.id, 'Raised NCR-204 for the weld');
  const mention = await send(priya, sp.id, `<@${me(ravi)}> cube results`);
  await hub.flows.idle();

  const seen = async (id: string) => { const a = await autoOf(ravi, id); return a ? [a.tags.join(), a.runs.map((r) => `${r.name}:${r.outcome}:${r.did}`).join('|')] : null; };
  assert.deepEqual(await seen(file.id), ['cad', 'File:ok:Tagged #cad']);
  assert.equal(await seen(other.id), null, 'a file whose name does not fit is left alone');
  assert.deepEqual(await seen(plain.id), ['approved', 'Tick:ok:Tagged #approved'], 'only the ✅ counted');
  assert.equal(await seen(poll.id), null, 'a No vote does not start the Yes rule');
  await priya.request('poll.vote', { messageId: poll.id, options: [0] });
  await hub.flows.idle();
  assert.deepEqual(await seen(poll.id), ['yes', 'Poll:ok:Tagged #yes']);
  assert.deepEqual(await seen(form.id), ['answered', 'Form:ok:Tagged #answered']);
  assert.deepEqual(await seen(words.id), ['stop', 'Words:ok:Tagged #stop']);
  assert.equal(await seen(near.id), null, 'keywords match whole words only');
  assert.deepEqual(await seen(ncr.id), ['ncr', 'Pattern:ok:Tagged #ncr']);
  assert.deepEqual(await seen(mention.id), ['qa', 'Mention:ok:Tagged #qa']);
  // the same for someone who opens the conversation later, in one list
  const list = await priya.request('msg.list', { convId: sp.id }) as { messages: Message[] } | Message[];
  assert.equal((Array.isArray(list) ? list : list.messages).filter((m) => m.auto?.runs.length).length, 7);
});

test('every kind of step says what it did on the message, in order', async () => {
  const { hub, owner, priya, ravi } = await office();
  const server = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200); res.end('ok'); }); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await owner.request('admin.flows.settings', { allowLan: true });
    const sp = await owner.request('conv.create', { kind: 'space', name: 'Steps', members: [me(priya), me(ravi)] });
    const log = await owner.request('conv.create', { kind: 'space', name: 'Log', members: [me(priya)] });
    await owner.request('flow.save', { convId: sp.id, name: 'Everything', graph: { trigger: { id: 't1', kind: 'file.added', types: ['pdf'] }, conditions: [], actions: [
      { id: 'a1', kind: 'extract' },
      { id: 'a2', kind: 'notify', to: [{ kind: 'user', id: me(ravi) }, { kind: 'role', id: 'author' }], text: '{{file.title}} rev {{file.revision}}' },
      { id: 'a3', kind: 'post', convId: log.id, text: '{{file.number}} shared by {{author.name}}' },
      { id: 'a4', kind: 'post', convId: null, text: 'Logged {{file.name}}' },
      { id: 'a5', kind: 'task', mode: 'reminder', to: [{ kind: 'user', id: me(ravi) }], text: 'Check {{file.name}}', dueInMinutes: 60 },
      { id: 'a6', kind: 'task', mode: 'todo', to: [{ kind: 'role', id: 'owner' }], text: '', dueInMinutes: 0 },
      { id: 'a7', kind: 'tag', tag: 'review' },
      { id: 'a8', kind: 'webhook', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, body: '' },
    ] } });
    const msg = await sendFile(hub, priya, sp.id, 'GA-9.pdf', pdfFile(['PLOT PLAN'], 'B', 'DDS-GA-9'));
    await hub.flows.idle();
    const a = await autoOf(ravi, msg.id);
    assert.equal(a?.runs[0].outcome, 'ok');
    assert.equal(a?.runs[0].did, 'Title block read · People notified · Posted in another Space · Posted here · Reminder set · Kept as a To do · Tagged #review · Webhook sent');
    // and each of them really happened
    assert.ok((await dmText(ravi, systemId(hub))).some((b) => b.startsWith('PLOT PLAN rev B')));
    const inLog = await priya.request('msg.list', { convId: log.id }) as { messages: Message[] } | Message[];
    assert.ok((Array.isArray(inLog) ? inLog : inLog.messages).some((m) => m.body === 'DDS-GA-9 shared by Priya'));
    assert.equal((await ravi.request('remind.list'))[0].text, 'Check GA-9.pdf');
    assert.deepEqual((await owner.request('desk.saved')).map((s) => s.message.id), [msg.id]);
    // what the rule posted carries no mark of its own and started nothing
    const here = await priya.request('msg.list', { convId: sp.id }) as { messages: Message[] } | Message[];
    const posted = (Array.isArray(here) ? here : here.messages).find((m) => m.body === 'Logged GA-9.pdf')!;
    assert.equal(posted.auto ?? null, null);
  } finally { server.close(); }
});

test('edge cases: several rules on one message, edits, deletion, replies, renamed and removed rules, test runs', async () => {
  const { hub, owner, priya, ravi } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Edges', members: [me(priya), me(ravi)] });
  const words = (name: string, pattern: string, tag: string) => owner.request('flow.save', { convId: sp.id, name, graph: { trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern }, conditions: [], actions: tagStep(tag) } });
  const first = await words('Urgent', 'urgent', 'urgent');
  const second = await words('Urgent too', 'urgent', 'urgent');
  await words('Weld', 'weld', 'weld');
  // two rules with the same tag and a third: one chip per tag, one mark per rule, oldest rule first
  const m = await send(priya, sp.id, 'urgent weld repair #urgent');
  await hub.flows.idle();
  let a = await autoOf(ravi, m.id);
  assert.deepEqual(a?.tags.sort(), ['urgent', 'weld']);
  assert.deepEqual(a?.runs.map((r) => [r.sheet, r.name]), [['A-01', 'Urgent'], ['A-02', 'Urgent too'], ['A-03', 'Weld']]);
  // editing the text keeps the tags and the marks, and does not run the rules again
  await priya.request('msg.edit', { messageId: m.id, body: 'urgent weld repair at grid C' });
  await hub.flows.idle();
  a = await autoOf(ravi, m.id);
  assert.deepEqual([a?.tags.sort(), a?.runs.length], [['urgent', 'weld'], 3]);
  assert.equal((await runsOf(owner, first.id)).length, 1);
  assert.deepEqual((await priya.request('search', { q: '#weld' })).messages.map((x) => x.message.id), [m.id]);
  // a renamed rule shows its new name; names stay unique here, but another conversation may reuse one
  await assert.rejects(owner.request('flow.save', { id: second.id, convId: sp.id, name: ' URGENT ', version: second.version, graph: second.graph }), /Another rule here is already called “URGENT”/);
  const renamed = await owner.request('flow.save', { id: second.id, convId: sp.id, name: 'Urgent (site)', version: second.version, graph: second.graph });
  await owner.request('flow.save', { id: renamed.id, convId: sp.id, name: 'Urgent (site)', version: renamed.version, graph: renamed.graph }); // its own name is not a clash
  const elsewhere = await owner.request('conv.create', { kind: 'space', name: 'Elsewhere', members: [me(priya)] });
  await owner.request('flow.save', { convId: elsewhere.id, name: 'Urgent', graph: first.graph });
  assert.deepEqual((await autoOf(ravi, m.id))?.runs.map((r) => r.name), ['Urgent', 'Urgent (site)', 'Weld']);
  // a removed rule takes its mark with it; the tag it added stays on the message
  await owner.request('flow.delete', { id: first.id });
  a = await autoOf(ravi, m.id);
  assert.deepEqual([a?.tags.sort(), a?.runs.map((r) => r.name)], [['urgent', 'weld'], ['Urgent (site)', 'Weld']]);
  // a reply in a side-track is a message like any other
  const reply = await send(ravi, sp.id, 'weld done', m.id);
  await hub.flows.idle();
  assert.deepEqual((await autoOf(priya, reply.id))?.runs.map((r) => r.did), ['Tagged #weld']);
  // a deleted message shows nothing
  await ravi.request('msg.delete', { messageId: reply.id });
  const left = await priya.request('msg.list', { convId: sp.id, parentId: m.id }) as { messages: Message[] } | Message[];
  assert.ok((Array.isArray(left) ? left : left.messages).every((x) => !x.auto));
  // a test run marks nothing, sends nothing and logs nothing
  const quiet = await send(priya, sp.id, 'nothing to see');
  let updates = 0;
  const count = (name: string, d: unknown) => { if (name === 'msg.updated' && (d as Message).id === quiet.id) updates++; };
  ravi.on('event', count);
  const dry = await owner.request('flow.test', { convId: sp.id, graph: { trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'nothing' }, conditions: [], actions: tagStep('seen') }, sample: { messageId: quiet.id } });
  assert.deepEqual([dry.matched, dry.steps[0].status, dry.steps[0].note], [true, 'would', 'Would tag the message #seen.']);
  await hub.flows.idle();
  ravi.off('event', count);
  assert.deepEqual([updates, await autoOf(ravi, quiet.id)], [0, null]);
});

test('edge cases for files: several PDFs, an encrypted PDF, an empty file, and the owner is not told the same thing twice', async () => {
  const { hub, owner, priya, ravi } = await office();
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Files', members: [me(ravi), me(owner)] });
  const flow = await priya.request('flow.save', { convId: sp.id, name: 'Review PDFs', graph: reviewRule });
  // two files on one message: the PDF is read, whichever comes first
  const sheet = await upload(hub, priya, 'notes.xlsx', Buffer.from('x'), 'application/vnd.ms-excel');
  const pdf = await upload(hub, priya, 'GA-5.pdf', pdfFile(['SECTION'], 'A', 'GA-5'));
  const both = await priya.request('msg.send', { convId: sp.id, body: '', files: [sheet.id, pdf.id], clientId: nextClientId() });
  // an encrypted PDF and an empty file fail with the reason; the tag step does not run
  const locked = await sendFile(hub, priya, sp.id, 'locked.pdf', buildPdf({ pages: [{ content: 'BT ET' }], encrypt: true }));
  const empty1 = await sendFile(hub, priya, sp.id, 'empty-1.pdf', Buffer.from(''));
  const empty2 = await sendFile(hub, priya, sp.id, 'empty-2.pdf', Buffer.from(''));
  await hub.flows.idle();
  assert.match((await runsOf(priya, flow.id)).at(-1)!.steps.map((s) => s.note).join(' '), /Read GA-5\.pdf: title “SECTION”, revision A, number GA-5\. Tagged #review\./);
  assert.deepEqual([(await autoOf(ravi, locked.id))!.runs[0].outcome, (await autoOf(ravi, locked.id))!.runs[0].did, (await autoOf(ravi, locked.id))!.tags], ['failed', 'Read the PDF title block failed', []]);
  for (const m of [empty1, empty2]) assert.equal((await autoOf(ravi, m.id))!.runs[0].did, 'Read the PDF title block failed');
  assert.deepEqual((await runsOf(priya, flow.id)).map((r) => r.outcome), ['failed', 'failed', 'failed', 'ok']);
  // the owner hears about each different trouble once, not once per file
  const told = (await dmText(priya, systemId(hub))).filter((b) => b.includes('Automation “Review PDFs” failed'));
  assert.deepEqual(told.map((b) => (/encrypted/.test(b) ? 'encrypted' : 'not a PDF')).sort(), ['encrypted', 'not a PDF']);
});

// ------------------------------------------------------------------ review of the first round: one test for each thing put right
test('a message keeps its mark however many times the rule runs afterwards (the mark is not read from the trimmed log)', async () => {
  const { hub, owner, priya } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Marks', members: [me(priya)] });
  const flow = await owner.request('flow.save', { convId: sp.id, name: 'Weld', graph: { trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'weld' }, conditions: [], actions: tagStep('weld') } });
  const first = await send(priya, sp.id, 'weld map issued');
  await hub.flows.idle();
  // what trimming the log to its last runs does to an older message's run
  hub.store.db.prepare('DELETE FROM flow_runs WHERE flow_id = ?').run(flow.id);
  assert.equal((await runsOf(owner, flow.id)).length, 0);
  assert.deepEqual((await autoOf(priya, first.id))?.runs.map((r) => [r.name, r.outcome, r.did]), [['Weld', 'ok', 'Tagged #weld']]);
});

test('apps from before "partial" and "skipped" are sent an outcome they know; the real one rides beside it', async () => {
  const { hub, owner, priya, ravi } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Old apps', members: [me(priya), me(ravi)] });
  const flow = await owner.request('flow.save', { convId: sp.id, name: 'Review PDFs', graph: { ...reviewRule, conditions: [{ id: 'c1', kind: 'author', people: [{ kind: 'user', id: me(priya) }], exclude: false }] } });
  const ran = nextEvent<{ flowId: string; run: FlowRun }>(owner, 'flow.ran', (d) => d.flowId === flow.id);
  await sendFile(hub, priya, sp.id, 'scan.pdf', buildPdf({ pages: [{ content: 'q 500 0 0 700 0 0 cm /Im0 Do Q' }] }));
  assert.deepEqual([(await ran).run.outcome, (await ran).run.result], ['ok', 'partial']);
  await sendFile(hub, ravi, sp.id, 'other.pdf', pdfFile(['X'], 'A', 'X-1'));
  await hub.flows.idle();
  const known = ['ok', 'failed', 'limited'];
  const raw = await owner.request('flow.runs', { id: flow.id });
  assert.deepEqual(raw.map((r) => [r.outcome, r.result]), [['limited', 'skipped'], ['ok', 'partial']]);
  assert.ok(raw.every((r) => known.includes(r.outcome)));
  const listed = (await owner.request('flow.list', { convId: sp.id })).find((f) => f.id === flow.id)!;
  assert.ok(known.includes(listed.lastRun!.outcome));
});

test('runs a condition stood back from are few, and never push real runs out of the log', async () => {
  const { hub, owner, priya, ravi } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Skips', members: [me(priya), me(ravi)] });
  const flow = await owner.request('flow.save', { convId: sp.id, name: 'From Priya', graph: { trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'weld' }, conditions: [{ id: 'c1', kind: 'author', people: [{ kind: 'user', id: me(priya) }], exclude: false }], actions: tagStep('weld') } });
  await send(priya, sp.id, 'weld one');
  let seen = 0;
  const count = (name: string, d: unknown) => { if (name === 'flow.ran' && (d as { run: FlowRun }).run.result === 'skipped') seen++; };
  owner.on('event', count);
  for (let i = 0; i < 12; i++) await send(ravi, sp.id, `weld from ravi ${i}`);
  await hub.flows.idle();
  owner.off('event', count);
  const runs = await runsOf(owner, flow.id);
  assert.equal(runs.filter((r) => r.outcome === 'skipped').length, 5, 'at most five a minute are logged');
  assert.equal(seen, 5, 'and only those are sent to the people watching the rule');
  assert.equal(runs.filter((r) => r.outcome === 'ok').length, 1, 'the real run is still there');
  // however many pile up over time, only the last ten are kept, apart from the runs that did something
  const row = hub.store.db.prepare('SELECT * FROM flow_runs WHERE flow_id = ? AND outcome = ?').get(flow.id, 'skipped') as Record<string, string | number | null>;
  for (let i = 0; i < 60; i++) hub.store.db.prepare('INSERT INTO flow_runs (id, flow_id, at, outcome, error, event, message_id, conv_id, steps) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(`OLD${String(i).padStart(23, '0')}`, flow.id, 1000 + i, 'skipped', row.error, row.event, row.message_id, row.conv_id, '[]');
  await send(priya, sp.id, 'weld two');
  await hub.flows.idle();
  const all = hub.store.db.prepare('SELECT outcome, COUNT(*) AS n FROM flow_runs WHERE flow_id = ? GROUP BY outcome ORDER BY outcome').all(flow.id) as Array<{ outcome: string; n: number }>;
  assert.deepEqual(all.map((r) => [r.outcome, r.n]), [['ok', 2], ['skipped', 65]], 'a real run does not trim the skipped ones, nor they it');
});

test('a value that may be empty: the rule saves with a warning, and the step that would post a blank is not run', async () => {
  const { hub, owner, priya } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Blanks', members: [me(priya)] });
  // the engine knows a message's file whatever started the rule, so {{file.name}} in a reaction rule works and saves
  const tick = await owner.request('flow.save', { convId: sp.id, name: 'Tick', graph: { trigger: { id: 't1', kind: 'reaction.added', emoji: '✅' }, conditions: [], actions: [{ id: 'a1', kind: 'post', convId: null, text: 'Approved: {{file.name}}' }, { id: 'a2', kind: 'tag', tag: 'approved' }] } });
  assert.deepEqual(lintGraph(tick.graph).map((i) => [i.level, i.nodeId]), [['warning', 'a1']]);
  const withFile = await sendFile(hub, priya, sp.id, 'GA-1.pdf', pdfFile(['PLAN'], 'A', 'GA-1'));
  const posted = nextEvent<Message>(priya, 'msg.new', (m) => m.authorId === hub.flows.botId);
  await owner.request('msg.react', { messageId: withFile.id, emoji: '✅', on: true });
  assert.equal((await posted).body, 'Approved: GA-1.pdf');
  const bare = await send(priya, sp.id, 'ready');
  await owner.request('msg.react', { messageId: bare.id, emoji: '✅', on: true });
  await hub.flows.idle();
  const run = (await runsOf(owner, tick.id))[0];
  // no file on the message is not trouble: the step is left out quietly, the log says why, the mark and the owner hear nothing of it
  assert.deepEqual([run.outcome, run.steps.map((s) => [s.status, s.note])], ['ok', [['skipped', 'Skipped: no file on this message.'], ['done', 'Tagged #approved.']]]);
  assert.equal((await autoOf(priya, bare.id))?.runs[0].did, 'Tagged #approved');
  // when that was all the rule had to do, the run is in the log only: no mark on the message
  const only = await owner.request('flow.save', { convId: sp.id, name: 'File said', graph: { trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'issued' }, conditions: [], actions: [{ id: 'a1', kind: 'post', convId: null, text: 'File: {{file.name}}' }] } });
  const plain = await send(priya, sp.id, 'issued today');
  await hub.flows.idle();
  const quiet = (await runsOf(owner, only.id))[0];
  assert.deepEqual([quiet.outcome, quiet.error], ['skipped', 'Skipped: no file on this message.']);
  assert.equal(await autoOf(priya, plain.id), null);
  assert.equal((await dmText(owner, systemId(hub))).filter((b) => b.includes('Automation “')).length, 0, 'the owner is not told');
  // a To do does not use its text, so a blank value there does not stop it
  const todo = await owner.request('flow.save', { convId: sp.id, name: 'Keep', graph: { trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'keep' }, conditions: [], actions: [{ id: 'a1', kind: 'task', mode: 'todo', to: [{ kind: 'role', id: 'owner' }], text: 'Look at {{file.name}}', dueInMinutes: 0 }] } });
  await send(priya, sp.id, 'keep this');
  await hub.flows.idle();
  assert.deepEqual((await runsOf(owner, todo.id))[0].steps.map((s) => s.status), ['done']);

  // a scan gives no title: nothing is posted with blanks in it, and the owner is told why
  const issue = await owner.request('flow.save', { convId: sp.id, name: 'Issued', graph: { trigger: { id: 't1', kind: 'file.added', types: ['pdf'], namePattern: 'scan*' }, conditions: [], actions: [
    { id: 'a1', kind: 'extract' }, { id: 'a2', kind: 'post', convId: null, text: 'Drawing {{file.title}} rev {{file.revision}} issued' }, { id: 'a3', kind: 'notify', to: [{ kind: 'role', id: 'owner' }], text: '{{file.name}} is in' }] } });
  let blanks = 0;
  const watch = (name: string, d: unknown) => { if (name === 'msg.new' && (d as Message).authorId === hub.flows.botId && /Drawing/.test((d as Message).body)) blanks++; };
  priya.on('event', watch);
  await sendFile(hub, priya, sp.id, 'scan-1.pdf', buildPdf({ pages: [{ content: 'q 500 0 0 700 0 0 cm /Im0 Do Q' }] }));
  await hub.flows.idle();
  priya.off('event', watch);
  const scan = (await runsOf(owner, issue.id))[0];
  assert.deepEqual([scan.outcome, scan.steps.map((s) => s.status), scan.steps[1].note], ['partial', ['empty', 'empty', 'done'], 'Not run: {{file.title}} is empty (the title block gave no title).']);
  assert.equal(blanks, 0, 'nothing was posted with blanks in it');
});

test('twenty scans are one message to the owner, not twenty', async () => {
  const { hub, owner, priya } = await office();
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Scans', members: [me(owner)] });
  await priya.request('flow.save', { convId: sp.id, name: 'Review PDFs', graph: reviewRule });
  for (let i = 0; i < 6; i++) await sendFile(hub, priya, sp.id, `scan-${i}.pdf`, buildPdf({ pages: [{ content: 'q 500 0 0 700 0 0 cm /Im0 Do Q' }] }));
  await hub.flows.idle();
  assert.equal((await dmText(priya, systemId(hub))).filter((b) => b.includes('Automation “Review PDFs” ran, but could not read the file')).length, 1);
});

test('rule names cannot be probed from outside; renaming or removing a rule corrects the marks on messages', async () => {
  const { hub, owner, priya, ravi } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Closed', members: [me(priya)], visibility: 'private' } as never);
  const flow = await owner.request('flow.save', { convId: sp.id, name: 'Secret weld rule', graph: { trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'weld' }, conditions: [], actions: tagStep('weld') } });
  // someone outside the conversation learns nothing from the answer, whichever name they try
  for (const name of ['Secret weld rule', 'Any other name']) await assert.rejects(ravi.request('flow.save', { convId: sp.id, name, graph: flow.graph }), /^FlowError: Conversation not found\.$|Conversation not found\./);
  const m = await send(priya, sp.id, 'weld map');
  await hub.flows.idle();
  const renamedSeen = nextEvent<Message>(priya, 'msg.updated', (x) => x.id === m.id && x.auto?.runs[0]?.name === 'Weld maps');
  const renamed = await owner.request('flow.save', { id: flow.id, convId: sp.id, name: 'Weld maps', version: flow.version, graph: flow.graph });
  assert.equal((await renamedSeen).auto?.runs[0].name, 'Weld maps');
  const gone = nextEvent<Message>(priya, 'msg.updated', (x) => x.id === m.id && !x.auto?.runs.length);
  await owner.request('flow.delete', { id: renamed.id });
  assert.deepEqual((await gone).auto?.tags, ['weld'], 'the mark went with the rule; the tag it added stays');
});

test('a conversation the rule does not watch is never logged, whatever the order of its conditions', async () => {
  const { hub, owner, priya, ravi } = await office();
  const a = await owner.request('conv.create', { kind: 'space', name: 'Watched', members: [me(priya), me(ravi)] });
  const b = await owner.request('conv.create', { kind: 'space', name: 'Elsewhere', members: [me(priya), me(ravi)] });
  const flow = await owner.request('flow.save', { convId: null, name: 'Priya in Watched', graph: { trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'weld' },
    conditions: [{ id: 'c1', kind: 'author', people: [{ kind: 'user', id: me(priya) }], exclude: false }, { id: 'c2', kind: 'conversation', convIds: [a.id] }], actions: tagStep('weld') } });
  let seen = 0;
  const count = (name: string, d: unknown) => { if (name === 'flow.ran' && (d as { flowId: string }).flowId === flow.id) seen++; };
  owner.on('event', count);
  await send(ravi, b.id, 'weld elsewhere, from someone else');
  await send(priya, b.id, 'weld elsewhere');
  await hub.flows.idle();
  assert.deepEqual([(await runsOf(owner, flow.id)).length, seen], [0, 0]);
  await send(ravi, a.id, 'weld here, from someone else');
  await hub.flows.idle();
  owner.off('event', count);
  assert.deepEqual((await runsOf(owner, flow.id)).map((r) => r.outcome), ['skipped'], 'in the watched conversation the other condition is still logged');
});

test('an office-wide mark: pushed and fetched alike, named for administrators only; marks go with their message', async () => {
  const { hub, owner, priya } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Pushes', members: [me(priya)] });
  await owner.request('flow.save', { convId: null, name: 'Office welds', graph: { trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'weld' }, conditions: [], actions: tagStep('weld') } });
  const marked = (c: HubClient) => nextEvent<Message>(c, 'msg.updated', (x) => !!x.auto?.runs.length);
  const [toAdmin, toMember] = [marked(owner), marked(priya)];
  const m = await send(priya, sp.id, 'weld log');
  assert.deepEqual([(await toAdmin).auto?.runs[0].name, (await toMember).auto?.runs[0].name], ['Office welds', null]);
  assert.deepEqual([(await autoOf(owner, m.id))?.runs[0].name, (await autoOf(priya, m.id))?.runs[0].name], ['Office welds', null]);
  await hub.flows.idle();
  const rows = () => (hub.store.db.prepare('SELECT (SELECT COUNT(*) FROM flow_marks WHERE message_id = ?) + (SELECT COUNT(*) FROM flow_tags WHERE message_id = ?) AS n').get(m.id, m.id) as { n: number }).n;
  assert.equal(rows(), 2);
  hub.messaging.purge(m.id);
  assert.equal(rows(), 0, 'a message removed for good takes its marks and tags with it');
});

test('one of two rules that share a name cannot be turned on until one is renamed', async () => {
  const { hub, owner, priya } = await office();
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Twins', members: [me(priya)] });
  const flow = await owner.request('flow.save', { convId: sp.id, name: 'Welds', graph: { trigger: { id: 't1', kind: 'message.matched', mode: 'keywords', pattern: 'weld' }, conditions: [], actions: tagStep('weld') } });
  // a twin from before names were checked
  hub.store.db.prepare('INSERT INTO flows (id, conv_id, owner_id, name, enabled, version, graph, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?, ?)').run('01OLDTWIN00000000000000000', sp.id, me(owner), 'welds', JSON.stringify(flow.graph), 1, 1, me(owner));
  await assert.rejects(owner.request('flow.enable', { id: '01OLDTWIN00000000000000000', enabled: true }), /Another rule here is also called “welds”/);
  await owner.request('flow.save', { id: '01OLDTWIN00000000000000000', convId: sp.id, name: 'Welds at night', version: 1, graph: flow.graph });
  assert.equal((await owner.request('flow.enable', { id: '01OLDTWIN00000000000000000', enabled: true })).enabled, true);
});

test('a guest in the conversation sees the mark on the message, never the rule, its run log or a run as it happens', async () => {
  const { hub, owner, priya, ravi } = await office();
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Client reviews', members: [me(ravi), me(owner)] });
  await owner.request('admin.setRole', { userId: me(ravi), role: 'guest' });
  assert.ok((await ravi.request('conv.list')).some((c: Conversation) => c.id === sp.id), 'the guest is still in the Space');
  const flow = await priya.request('flow.save', { convId: sp.id, name: 'Review PDFs', graph: reviewRule });
  let ranToGuest = 0;
  ravi.on('event', (n: string) => { if (n === 'flow.ran' || n === 'flow.updated') ranToGuest++; });
  const [shown, ranToMember] = [ranOn(ravi, 'GA-102.pdf'), nextEvent(priya, 'flow.ran')];
  await sendFile(hub, priya, sp.id, 'GA-102.pdf', pdfFile(['GENERAL ARRANGEMENT'], 'A', 'DDS-GA-102'));
  assert.equal((await shown).auto!.runs[0].did, 'Title block read · Tagged #review');
  await ranToMember;
  await hub.flows.idle();
  await priya.request('flow.enable', { id: flow.id, enabled: false });
  assert.equal((await runsOf(priya, flow.id)).length, 1);
  assert.deepEqual(await ravi.request('flow.list', { convId: sp.id }), []);
  await assert.rejects(ravi.request('flow.runs', { id: flow.id }), /no longer exists/);
  await assert.rejects(ravi.request('flow.test', { convId: sp.id, graph: reviewRule, sample: {} }), /Guests cannot test automations/);
  assert.equal(ranToGuest, 0, 'no run and no rule is pushed to a guest');
});
