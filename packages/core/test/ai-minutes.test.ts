import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAiDraft, chunkLines, decisionRef, estimateTokens, implementationOf, subjectScore, subjectWords } from '../src/index.ts';
import type { AiDraft, AiLine } from '../src/index.ts';

const t0 = Date.parse('2026-12-02T10:00:00');
const said: Array<[string, string]> = [
  ['Sanjay Patil', 'The MTO for area 300 is about eighty percent done, valves are pending.'],
  ['Karthik R', 'Should we switch the valve supplier to the cheaper one from Pune?'],
  ['Leela Iyer', 'No, their delivery record is bad, we lost three weeks last time. I don\'t agree.'],
  ['Sanjay Patil', 'Yeah let\'s not change suppliers now.'],
  ['Leela Iyer', 'The stress analysis for line 2-CW-104 failed at the pump nozzle, we need an extra spring support.'],
  ['Sanjay Patil', 'Karthik, can you rerun Caesar with a spring hanger near the pump by Wednesday?'],
  ['Karthik R', 'Sure, Wednesday is fine.'],
];
const lines: AiLine[] = said.map(([speaker, text], i) => ({ n: i + 1, at: t0 + i * 30_000, speaker, userId: `u${i}`, text }));
const people = [{ id: 'a', name: 'Sanjay Patil' }, { id: 'b', name: 'Leela Iyer' }, { id: 'c', name: 'Karthik R' }];
const meta = { model: 'test', at: t0, speakers: [] };

test('AI minutes: what the transcript supports is kept, what it does not is dropped', () => {
  const draft: AiDraft = {
    overview: 'The team reviewed the MTO and a failed stress check.',
    summary: [{ text: 'The MTO for area 300 is eighty percent done with valves pending.', line: 1 }, { text: 'The budget was increased by ten percent.', line: 2 }],
    topics: [{ title: 'Stress analysis', points: [{ text: 'Line 2-CW-104 failed at the pump nozzle and needs a spring support.', line: 5 }, { text: 'Invented point', line: 99 }] }],
    decisions: [
      { decision: 'Switch the valve supplier to the Pune supplier', status: 'approved', proposed_by: 'Karthik R', approved_by: 'Leela Iyer', line: 2 },
      { decision: 'Add a spring support near the pump nozzle on line 2-CW-104', status: 'approved', proposed_by: 'Leela Iyer', approved_by: 'Suresh Menon', line: 5 },
    ],
    actions: [
      { task: 'Rerun Caesar with a spring hanger near the pump', owner: 'Karthik', due: 'Wednesday', line: 6 },
      { task: 'Order the valves from Pune', owner: 'Suresh Menon', due: 'Monday', line: 2 },
      { task: 'Buy a new plotter for the drafting room', owner: 'Suresh Menon', due: 'Monday', line: 3 },
    ],
    open_questions: [],
  };
  const m = checkAiDraft([draft], { lines, people, today: '2026-12-02' }, meta);
  assert.equal(m.summary.length, 1, 'a summary point with no support in its line is dropped');
  assert.equal(m.topics[0].points.length, 1, 'a point citing a line that does not exist is dropped');
  const pune = m.decisions.find((d) => /Pune/.test(d.text))!;
  assert.equal(pune.status, 'deferred', 'a proposal someone said no to is never shown as approved');
  const spring = m.decisions.find((d) => /spring/.test(d.text))!;
  assert.equal(spring.approvedBy, null, 'a person nobody named is not kept');
  const caesar = m.actions.find((a) => /Caesar/.test(a.task))!;
  assert.equal(caesar.owner, 'Karthik R');
  assert.equal(caesar.due, '2026-12-09', 'Wednesday, said in the line, resolved to a date');
  const order = m.actions.find((a) => /Order the valves/.test(a.task));
  assert.ok(!order || (order.owner === null && order.due === null), 'no invented owner or date');
  const plotter = m.actions.find((a) => /plotter/.test(a.task))!;
  assert.equal(plotter.check, 'unsure', 'an action point no line says is kept for a person to check, not dropped');
  assert.ok(plotter.owner === null && plotter.due === null, 'no invented owner or date');
  assert.equal(m.ai!.unsure, 1);
  assert.ok(m.ai!.dropped >= 2);
});

test('AI minutes: "approved" with nobody agreeing nearby is left open', () => {
  const quiet: AiLine[] = [
    { n: 1, at: t0, speaker: 'Karthik R', userId: 'c', text: 'Maybe we could move the pipe rack north by two metres.' },
    { n: 2, at: t0 + 5000, speaker: 'Karthik R', userId: 'c', text: 'I will draw it up for the client meeting.' },
  ];
  const m = checkAiDraft([{ overview: '', summary: [], topics: [], open_questions: [], actions: [],
    decisions: [{ decision: 'Move the pipe rack north by two metres', status: 'approved', proposed_by: 'Karthik R', approved_by: 'Sanjay Patil', line: 1 }] }], { lines: quiet, people, today: '2026-12-02' }, meta);
  assert.equal(m.decisions[0].status, 'deferred');
  assert.equal(m.decisions[0].approvedBy, null);
});

test('long transcripts are cut between lines, with a little overlap', () => {
  const many: AiLine[] = Array.from({ length: 400 }, (_, i) => ({ n: i + 1, at: i, speaker: 'A', userId: 'a', text: 'x'.repeat(100) }));
  const parts = chunkLines(many, 2_500);
  assert.ok(parts.length >= 4);
  assert.equal(parts[1][0].n, parts[0][parts[0].length - 3].n);
});

test('parts are sized in tokens: Tamil or Hindi counts for more than English of the same length', () => {
  const en = 'The support layout drawing is shared in the thread for review.';
  const ta = 'சப்போர்ட் லேஅவுட் டிராயிங் திரெட்டில் ஷேர் பண்ணிட்டேன், பாருங்க.';
  const hi = 'मैंने support layout drawing thread में share कर दी है, देख लीजिए.';
  assert.ok(estimateTokens(en) >= en.length / 4);
  assert.ok(estimateTokens(ta) / ta.length > 1.5 * (estimateTokens(en) / en.length));
  assert.ok(estimateTokens(hi) / hi.length > estimateTokens(en) / en.length);
  // measured: a Tamil part of 12,000 characters was 5,510 tokens; the estimate is never below that
  assert.ok(estimateTokens('ன'.repeat(12_000)) >= 5_510);
  const mk = (text: string): AiLine[] => Array.from({ length: 300 }, (_, i) => ({ n: i + 1, at: i, speaker: 'A', userId: 'a', text }));
  assert.ok(chunkLines(mk(ta)).length > chunkLines(mk(en.padEnd(ta.length, '.'))).length);
});

// English minutes of a Hindi or a Tamil meeting: the agreement, the "no" and the dates were said
// in Hindi or Tamil, and the checks must find them there (11 Dec 2026: a turned-down proposal
// became "deferred" with its approver dropped, and "बुधवार तक" lost its date).
const mixed = (said: Array<[string, string]>): AiLine[] => said.map(([speaker, text], i) => ({ n: i + 1, at: t0 + i * 20_000, speaker, userId: `u-${speaker}`, text }));
const friday = '2026-12-11';

test('a Hindi meeting: agreed, turned down and dates in Devanagari are kept', () => {
  const hiLines = mixed([
    ['Rajesh Gupta', 'मेरा suggestion है कि हम test packages को system-wise split करें.'],
    ['Neha Verma', 'ठीक है, agreed. Test packages system-wise split होंगे.'],
    ['Rajesh Gupta', 'मैं marked-up P&ID पर test boundaries update कर दूँगा, बुधवार तक.'],
    ['Pooja Singh', 'Gauge calibration certificates भी चाहिए, वो site से आएँगे.'],
    ['Amit Sharma', 'Steam line N-105 में drain point नहीं है. मेरा proposal है कि इस line पर hydrotest की जगह pneumatic test कर लें.'],
    ['Neha Verma', 'नहीं, pneumatic test नहीं करेंगे. Safety का risk है और client spec में hydrotest ही लिखा है.'],
    ['Amit Sharma', 'ठीक है, hydrotest ही करेंगे.'],
    ['Pooja Singh', 'मैं आज ही client को cooling water test package भेज दूँगी.'],
  ]);
  const hiPeople = ['Rajesh Gupta', 'Neha Verma', 'Pooja Singh', 'Amit Sharma'].map((name) => ({ id: `u-${name}`, name }));
  const m = checkAiDraft([{ overview: '', summary: [], topics: [], open_questions: [],
    decisions: [
      { decision: 'Split the test packages system-wise', status: 'approved', proposed_by: 'Rajesh Gupta', approved_by: 'Neha Verma', line: 2 },
      { decision: 'Pneumatic test on steam line N-105 in place of the hydrotest', status: 'rejected', proposed_by: 'Amit Sharma', approved_by: 'Neha Verma', line: 6 },
    ],
    actions: [
      { task: 'Update the test boundaries on the marked-up P&ID', owner: 'Rajesh Gupta', due: 'Wednesday', line: 3 },
      { task: 'Send the cooling water test package to the client', owner: 'Pooja Singh', due: 'today', line: 8 },
    ] }], { lines: hiLines, people: hiPeople, today: friday }, meta);
  assert.deepEqual(m.decisions.map((d) => [d.status, d.proposedBy, d.approvedBy]), [['approved', 'Rajesh Gupta', 'Neha Verma'], ['rejected', 'Amit Sharma', 'Neha Verma']]);
  assert.deepEqual(m.actions.map((a) => [a.owner, a.due]), [['Rajesh Gupta', '2026-12-16'], ['Pooja Singh', friday]]);
  assert.equal(m.ai?.dropped, 0);
});

test('a Tamil meeting: agreed, turned down and dates in Tamil are kept', () => {
  const taLines = mixed([
    ['Murugan Pillai', 'என்னோட suggestion, pump nozzle பக்கத்துல trunnion-ஐ எடுத்துட்டு shoe support போடலாம்.'],
    ['Kavitha Rajan', 'சரி, agreed. Trunnion-க்கு பதிலா shoe support போடலாம்.'],
    ['Divya Sundaram', 'நான் nozzle load check-ஐ CAESAR-ல rerun பண்ணி புதன்கிழமைக்குள்ள முடிச்சிடுவேன்.'],
    ['Murugan Pillai', 'நான் support drawing-ஐ update பண்ணி நாளைக்குள்ள குடுக்குறேன்.'],
    ['Senthil Kumar', 'Rack-ல clash இருக்கு. நான் propose பண்றேன், pipe rack height-ஐ 500 mm உயர்த்தலாம்.'],
    ['Kavitha Rajan', 'இல்லை, rack height மாத்த முடியாது. Civil foundation already freeze ஆயிடுச்சு.'],
    ['Senthil Kumar', 'சரி, rack height மாத்த வேண்டாம்.'],
  ]);
  const taPeople = ['Murugan Pillai', 'Kavitha Rajan', 'Divya Sundaram', 'Senthil Kumar'].map((name) => ({ id: `u-${name}`, name }));
  const m = checkAiDraft([{ overview: '', summary: [], topics: [], open_questions: [],
    decisions: [
      { decision: 'Replace the trunnion near the pump nozzle with a shoe support', status: 'approved', proposed_by: 'Murugan Pillai', approved_by: 'Kavitha Rajan', line: 2 },
      { decision: 'Raise the pipe rack height by 500 mm', status: 'rejected', proposed_by: 'Senthil Kumar', approved_by: 'Kavitha Rajan', line: 6 },
    ],
    actions: [
      { task: 'Rerun the nozzle load check in CAESAR', owner: 'Divya Sundaram', due: 'Wednesday', line: 3 },
      { task: 'Update the support drawing', owner: 'Murugan Pillai', due: 'tomorrow', line: 4 },
    ] }], { lines: taLines, people: taPeople, today: friday }, meta);
  assert.deepEqual(m.decisions.map((d) => [d.status, d.proposedBy, d.approvedBy]), [['approved', 'Murugan Pillai', 'Kavitha Rajan'], ['rejected', 'Senthil Kumar', 'Kavitha Rajan']]);
  assert.deepEqual(m.actions.map((a) => [a.owner, a.due]), [['Divya Sundaram', '2026-12-16'], ['Murugan Pillai', '2026-12-12']]);
});

// what the packaged app and the real model gave on 21 Dec 2026 (one person chairing, Hindi and Tamil among the English)
test('Hindi and Tamil lines in an English meeting: weekdays, "I will" and names are read; cited lines leave the words', () => {
  const l = mixed([
    ['Vikram Shah', 'Ravi Pump Skid का drawing गुरुवार तक client को भेज देना'],
    ['Vikram Shah', 'पाइप रैक पर painting का काम अभी बाक़ी है'],
    ['Vikram Shah', 'हमने तय किया है कि Freshing का काम शनिवार को होगा'],
    ['Vikram Shah', 'இப்போது support drawing பற்றி பேசலாம்'],
    ['Vikram Shah', 'நான் நாளை support drawing-ஐ சரிபார்த்து அனுப்புகிறேன்.'],
    ['Vikram Shah', 'வால்வ் list-ஐ வெள்ளிக்கிழமை வெளியிட முடிவுசெய்துள்ளோம்'],
    ['Vikram Shah', 'I will send the revised stress report to the client by Friday.'],
    ['Vikram Shah', 'रवि line list भेज देगा'],
    ['Vikram Shah', 'Someone should call the pump vendor.'],
    ['Vikram Shah', 'Nothing more on that.'], ['Vikram Shah', 'Fine.'], ['Vikram Shah', 'Next.'],
    ['Vikram Shah', 'Rabi please update the line list by Wednesday.'],
  ]);
  const m = checkAiDraft([{ overview: 'Lot 3 review', summary: [{ text: 'The valve list goes out on Friday (line 6), not that of (line 205).', line: 6 }], topics: [], open_questions: [],
    decisions: [
      { decision: 'Freshing work will be on Saturday', status: 'approved', proposed_by: null, approved_by: null, line: 3 },
      { decision: 'Release the valve list on Friday', status: 'approved', proposed_by: null, approved_by: null, line: 6 },
    ],
    actions: [
      { task: 'Send the Pump Skid drawing to the client', owner: 'Ravi', due: 'गुरुवार', line: 1 },
      { task: 'Check and send the support drawing', owner: null, due: 'tomorrow', line: 5 },
      { task: 'Send the revised stress report to the client (line 7)', owner: null, due: 'Friday', line: 7 },
      { task: 'Send the line list', owner: 'रवि', due: null, line: 8 },
      { task: 'Call the pump vendor', owner: null, due: null, line: 9 },
      { task: 'Update the line list', owner: 'Ravi', due: 'Wednesday', line: 13 },
    ] }], { lines: l, people: [{ id: 'v', name: 'Vikram Shah' }], today: '2026-12-21' }, meta);
  assert.deepEqual(m.decisions.map((d) => [d.text, d.status, d.check]), [['Freshing work will be on Saturday', 'approved', undefined], ['Release the valve list on Friday', 'approved', undefined]]);
  assert.deepEqual(m.actions.map((a) => [a.task, a.owner, a.due]), [
    ['Send the Pump Skid drawing to the client', 'Ravi', '2026-12-24'],
    ['Check and send the support drawing', 'Vikram Shah', '2026-12-22'],
    ['Send the revised stress report to the client', 'Vikram Shah', '2026-12-25'],
    ['Send the line list', 'रवि', null],
    ['Call the pump vendor', null, null],
    ['Update the line list', 'Ravi', '2026-12-23'],
  ]);
  assert.equal(m.summary[0].text, 'The valve list goes out on Friday, not that of (line 205).');
  assert.equal(m.ai?.dropped, 0);
  assert.equal(m.ai?.unsure, undefined);
});

test('a "no" in Hindi or Tamil is not taken as agreement, and a date not said is not kept', () => {
  const l = mixed([
    ['Amit Sharma', 'मेरा proposal है कि pneumatic test कर लें.'],
    ['Neha Verma', 'नहीं, pneumatic test नहीं करेंगे.'],
    ['Amit Sharma', 'मैं client से blind locations पूछ लूँगा.'],
  ]);
  const ppl = ['Amit Sharma', 'Neha Verma'].map((name) => ({ id: `u-${name}`, name }));
  const m = checkAiDraft([{ overview: '', summary: [], topics: [], open_questions: [],
    decisions: [{ decision: 'Do a pneumatic test', status: 'approved', proposed_by: 'Amit Sharma', approved_by: 'Neha Verma', line: 2 }],
    actions: [{ task: 'Ask the client for the blind locations', owner: 'Amit Sharma', due: 'Friday', line: 3 }] }], { lines: l, people: ppl, today: friday }, meta);
  assert.equal(m.decisions[0].status, 'deferred');
  assert.equal(m.actions[0].due, null);
});

test('decision numbers, implementation and subjects', () => {
  assert.equal(decisionRef(2027, 1), 'DEC-2027-001');
  assert.equal(implementationOf([], null), 'pending');
  assert.equal(implementationOf([{ status: 'open' }, { status: 'done' }], null), 'in-progress');
  assert.equal(implementationOf([{ status: 'done' }, { status: 'dropped' }], null), 'done');
  assert.ok(subjectWords('The FST/P12513 isometrics submission').includes('fst/p12513'));
  const df = new Map<string, number>();
  const a = 'Submit FST isometrics through the client portal with a transmittal';
  assert.ok(subjectScore(a, 'FST isometric submission goes through the portal', df, 10) > subjectScore(a, 'Cooling water header to 10 inch', df, 10));
});

test('AI minutes: a "no" about one thing does not unsettle another decision, or the speaker\'s own counter-proposal', () => {
  const ls: AiLine[] = [
    ['Ravi Kumar', 'I think we should go from 8 inch to 10 inch schedule 40 on the header.'],
    ['Priya Raman', 'Agreed, we change the cooling water header to 10 inch schedule 40.'],
    ['Ravi Kumar', 'Should we put the new fire water line on the north rack second tier?'],
    ['Priya Raman', 'No, the north rack is reserved for future expansion. Let us keep fire water on the south rack.'],
    ['Ravi Kumar', 'Okay, south rack then.'],
  ].map(([speaker, text], i) => ({ n: i + 1, at: t0 + i * 8000, speaker, userId: `u${i}`, text }));
  const ppl = [{ id: 'r', name: 'Ravi Kumar' }, { id: 'p', name: 'Priya Raman' }];
  const m = checkAiDraft([{ overview: '', summary: [], topics: [], actions: [], open_questions: [], decisions: [
    { decision: 'Change the cooling water header to 10 inch schedule 40', status: 'approved', proposed_by: 'Ravi Kumar', approved_by: 'Priya Raman', line: 2 },
    { decision: 'Keep the fire water line on the south rack', status: 'approved', proposed_by: 'Priya Raman', approved_by: 'Ravi Kumar', line: 4 },
    { decision: 'Put the fire water line on the north rack second tier', status: 'approved', proposed_by: 'Ravi Kumar', approved_by: 'Priya Raman', line: 3 },
  ] }], { lines: ls, people: ppl, today: '2026-12-02' }, meta);
  const st = Object.fromEntries(m.decisions.map((d) => [d.text.split(' ').slice(0, 3).join(' '), d.status]));
  assert.equal(st['Change the cooling'], 'approved');
  assert.equal(st['Keep the fire'], 'approved', 'her own "No, … let us keep" approves her proposal');
  assert.equal(st['Put the fire'], 'deferred', 'the north rack was turned down: never shown as approved');
});

test('AI minutes: a ruling that begins with "No" stands as its own decision; the proposal it turns down does not pass as agreed', () => {
  const talk: Array<[string, string]> = [
    ['Ravi Kumar', 'I propose we change the cooling water headers to stainless steel.'],
    ['Priya Raman', 'Agreed. We will use stainless steel for the cooling water headers.'],
    ['Ravi Kumar', 'I suggest we outsource the stress analysis of these lines to the consultant.'],
    ['Priya Raman', 'No, we are not going to outsource it. The stress analysis stays in house.'],
    ['Ravi Kumar', 'Understood, it stays with our team.'],
  ];
  const ls: AiLine[] = talk.map(([speaker, text], i) => ({ n: i + 1, at: t0 + i * 9000, speaker, userId: speaker, text }));
  const ctx = { lines: ls, people: [{ id: 'p', name: 'Priya Raman' }, { id: 'r', name: 'Ravi Kumar' }], today: '2026-12-02' };
  const base = { overview: 'x', summary: [], topics: [], actions: [], open_questions: [] };
  const ruling = checkAiDraft([{ ...base, decisions: [{ decision: 'Stress analysis to remain in-house and not outsourced', status: 'approved', proposed_by: 'Ravi Kumar', approved_by: 'Priya Raman', line: 4 }] }], ctx, meta);
  assert.equal(ruling.decisions[0].status, 'approved', 'her "No" is the ruling, not a no to it');
  const proposal = checkAiDraft([{ ...base, decisions: [{ decision: 'Outsource the stress analysis to the consultant', status: 'approved', proposed_by: 'Ravi Kumar', approved_by: 'Priya Raman', line: 4 }] }], ctx, meta);
  assert.equal(proposal.decisions[0].status, 'deferred', 'what she said no to is never shown as agreed');
});

test('AI minutes: work given to one person with a date is an action point, even when the model calls it a decision', () => {
  const said2: Array<[string, string]> = [
    ['Sanjay Patil', 'I propose we move the pump skid two metres north to clear the pipe rack.'],
    ['Leela Iyer', 'Agreed, it is decided, we will move the pump skid two metres north.'],
    ['Leela Iyer', 'Karthik will update the layout drawing by Friday.'],
    ['Sanjay Patil', 'We will freeze the layout by Friday, agreed.'],
  ];
  const ls: AiLine[] = said2.map(([speaker, text], i) => ({ n: i + 1, at: t0 + i * 30_000, speaker, userId: `u${i}`, text }));
  const draft: AiDraft = {
    overview: '', summary: [], topics: [], open_questions: [],
    decisions: [
      { decision: 'Move the pump skid two metres north', status: 'approved', proposed_by: 'Sanjay Patil', approved_by: 'Leela Iyer', line: 2 },
      { decision: 'Update the layout drawing by Friday', status: 'approved', proposed_by: 'Leela Iyer', approved_by: null, line: 3 },
      { decision: 'Freeze the layout by Friday', status: 'approved', proposed_by: 'Sanjay Patil', approved_by: null, line: 4 },
    ],
    actions: [],
  };
  const m = checkAiDraft([draft], { lines: ls, people, today: '2026-12-02' }, meta);
  assert.deepEqual(m.decisions.map((d) => d.text), ['Move the pump skid two metres north', 'Freeze the layout by Friday']);
  assert.equal(m.actions.length, 1);
  assert.equal(m.actions[0].task, 'Update the layout drawing by Friday');
  assert.equal(m.actions[0].owner, 'Karthik R');
  assert.equal(m.actions[0].due, '2026-12-04');
});

test('AI minutes: a wrong line number in a long meeting relinks to the one line that says it, or is kept to check', () => {
  // the 3-hour benchmark meeting: the model cited 1725 for line 1275
  const long: AiLine[] = Array.from({ length: 1800 }, (_, i) => ({ n: i + 1, at: t0 + i * 6_000, speaker: i % 2 ? 'Sanjay Patil' : 'Leela Iyer', userId: 'u', text: `Line ${i + 1} about the support schedule review for area ${300 + (i % 7)}.` }));
  long[1274] = { ...long[1274], speaker: 'Deepa Nair', text: 'I will send the extension request to client today.' };
  long[1724] = { ...long[1724], speaker: 'Sanjay Patil', text: 'The hydrotest packs for area 400 are with the client now.' };
  const team = [...people, { id: 'd', name: 'Deepa Nair' }];
  const draft = (line: number, owner: string | null): AiDraft => ({ overview: '', summary: [], topics: [], decisions: [], open_questions: [],
    actions: [{ task: 'Send the extension request to the client', owner, due: 'today', line }] });
  const m = checkAiDraft([draft(1725, 'Deepa')], { lines: long, people: team, today: '2026-12-11' }, meta);
  assert.equal(m.actions.length, 1, 'never dropped');
  const a = m.actions[0];
  assert.equal(a.check, 'line');
  assert.equal(a.at, long[1274].at, 'linked to line 1275');
  assert.equal(a.owner, 'Deepa Nair');
  assert.equal(a.due, '2026-12-11', 'its date checked against the line it now cites');
  assert.equal(m.ai!.dropped, 0);
  // two lines say it: no guessing between them, kept to check
  const twice = long.map((l) => (l.n === 1290 ? { ...l, speaker: 'Deepa Nair', text: 'Yes I will send the extension request to the client.' } : l));
  const b = checkAiDraft([draft(1725, 'Deepa')], { lines: twice, people: team, today: '2026-12-11' }, meta).actions[0];
  assert.equal(b.check, 'unsure');
  assert.equal(b.task, 'Send the extension request to the client');
  // said by someone else than its owner: not relinked
  const c = checkAiDraft([draft(1725, 'Sanjay Patil')], { lines: long, people: team, today: '2026-12-11' }, meta).actions[0];
  assert.equal(c.check, 'unsure');
  // a decision too: relinked when one line says it, by its proposer
  const d = checkAiDraft([{ overview: '', summary: [], topics: [], actions: [], open_questions: [],
    decisions: [{ decision: 'Send the extension request to the client', status: 'approved', proposed_by: 'Deepa Nair', approved_by: null, line: 1725 }] }], { lines: long, people: team, today: '2026-12-11' }, meta).decisions[0];
  assert.equal(d.check, 'line');
  assert.equal(d.at, long[1274].at);
});
