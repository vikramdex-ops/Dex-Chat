import test from 'node:test';
import assert from 'node:assert/strict';
import { applyVocab, cleanSpeech, prepareVocab, reword, spokenAction, writeMinutes } from '../src/index.ts';
import type { MinutesLine } from '../src/index.ts';

const people = [{ id: 'u1', name: 'Ravi Kumar' }, { id: 'u2', name: 'Meera Nair' }, { id: 'u3', name: 'Vikram Shah' }, { id: 'web:g1', name: 'Mr Rao' }];
const today = '2026-12-02'; // a Wednesday

test('cleanSpeech drops fillers, stutters and repeats', () => {
  assert.equal(cleanSpeech('um so we we need to uh check the the nozzle loads you know'), 'So we need to check the nozzle loads.');
  assert.equal(cleanSpeech('I- I think, you know, the header is fine'), 'I think, the header is fine.');
  assert.equal(cleanSpeech('   '), '');
});

test('spokenAction reads work handed out aloud', () => {
  const ctx = { people, today, speaker: { id: 'u3', name: 'Vikram Shah' } };
  const a = spokenAction('Action point for Ravi: send the revised GA by Friday', ctx)!;
  assert.equal(a.owner?.id, 'u1');
  assert.equal(a.due, '2026-12-04');
  assert.match(a.task, /^Send the revised GA/);
  const b = spokenAction('Meera, can you check the nozzle loads with the vendor next week?', ctx)!;
  assert.equal(b.owner?.id, 'u2');
  assert.match(b.task, /check the nozzle loads/i);
  const c = spokenAction("I'll update the MTO by tomorrow", ctx)!;
  assert.equal(c.owner?.id, 'u3');
  assert.equal(c.due, '2026-12-03');
  const d = spokenAction('Ravi will send the isometrics to the client', ctx)!;
  assert.equal(d.owner?.id, 'u1');
  assert.equal(spokenAction('I think the header is fine', ctx), null);
  assert.equal(spokenAction('Let me share my screen', ctx), null);
  assert.equal(spokenAction('Good morning everyone', ctx), null);
  assert.equal(spokenAction('It will be hot tomorrow', ctx), null);
});

test('reword writes minutes in the third person', () => {
  assert.equal(reword("I'll send the GA by Friday.", 'Ravi Kumar'), 'Ravi will send the GA by Friday.');
  assert.equal(reword('I think we should use schedule 40 pipe.', 'Meera Nair'), 'Meera felt that the team should use schedule 40 pipe.');
  assert.equal(reword('We agreed to route the line along the north rack.', 'Ravi Kumar'), 'The team agreed to route the line along the north rack.');
  assert.equal(reword('Can we reuse the old supports?', 'Vikram Shah'), 'Vikram asked whether the team can reuse the old supports.');
  assert.equal(reword('The vendor drawings are delayed by two weeks.', 'Mr Rao'), 'Mr Rao raised a concern that the vendor drawings are delayed by two weeks.');
  assert.equal(reword('I have sent the markups to the modeller.', 'Meera Nair'), 'Meera has sent the markups to the modeller.');
});

test('vocabulary writes known names the list way', () => {
  const v = prepareVocab(['Meera', 'Dexterity', 'FST/P12513', 'Ravi']);
  assert.equal(applyVocab('Mira will check it', v), 'Meera will check it');
  assert.equal(applyVocab('welcome to dexterity', v), 'welcome to Dexterity');
  assert.equal(applyVocab('the line is fine', v), 'the line is fine');
  assert.equal(applyVocab('Rabi sent it', v), 'Ravi sent it');
});

function meeting(): MinutesLine[] {
  const t0 = Date.parse('2026-12-02T10:00:00');
  const said: Array<[string, string, string]> = [
    ['u3', 'Vikram Shah', 'Good morning everyone. Can you all hear me?'],
    ['u1', 'Ravi Kumar', 'Yes, good morning.'],
    ['u3', 'Vikram Shah', "Okay so let's start with the cooling water header. The hydraulic check showed the header is undersized for the new pumps."],
    ['u2', 'Meera Nair', 'Um, I think we should go from 8 inch to 10 inch schedule 40 on the header.'],
    ['u1', 'Ravi Kumar', 'Agreed, 10 inch makes sense, the pressure drop at 8 inch is too high.'],
    ['u3', 'Vikram Shah', 'Okay, so we agreed to change the cooling water header to 10 inch schedule 40.'],
    ['u3', 'Vikram Shah', 'Ravi, can you update the isometrics for the header by Friday?'],
    ['u1', 'Ravi Kumar', "Sure, I'll update the isometrics and the MTO by Friday."],
    ['web:g1', 'Mr Rao', 'The vendor drawings for the pumps are delayed by two weeks, that is a risk for the nozzle loads.'],
    ['u2', 'Meera Nair', 'Then the nozzle load check on the pumps will have to wait for the vendor drawings.'],
    ['u3', 'Vikram Shah', 'Meera, please check the nozzle loads with the vendor next week once the drawings come.'],
    ['u2', 'Meera Nair', 'Okay, I will do that.'],
    ['u3', 'Vikram Shah', 'Next is the pipe rack. The north rack has space on the second tier for the new lines.'],
    ['u1', 'Ravi Kumar', 'Should we route the new fire water line on the north rack second tier?'],
    ['u2', 'Meera Nair', 'Yes, that works, the clash check was clean there.'],
    ['u3', 'Vikram Shah', 'Who is going to talk to the client about the tie-in shutdown window?'],
    ['u3', 'Vikram Shah', 'Okay, thank you all, bye.'],
  ];
  return said.map(([userId, name, text], i) => ({ userId, name, text, at: t0 + i * 40_000 }));
}

test('writeMinutes: summary, decisions, actions, open questions', () => {
  const lines = meeting();
  const m = writeMinutes({ title: 'Utilities review', startedAt: lines[0].at, endedAt: lines[lines.length - 1].at + 30_000, lines, people, today });
  assert.equal(m.empty, false);
  assert.match(m.overview, /^Vikram, Meera, Ravi and Mr Rao met for 11 min/);
  assert.ok(m.summary.length >= 2, 'a summary');
  assert.ok(m.decisions.some((d) => /10 inch/.test(d.text)), `decisions: ${JSON.stringify(m.decisions)}`);
  assert.ok(m.decisions.some((d) => /north rack/i.test(d.text)), `proposal + agreement is a decision: ${JSON.stringify(m.decisions)}`);
  assert.ok(m.actions.some((a) => a.owner === 'Ravi Kumar' && a.due === '2026-12-04'), `actions: ${JSON.stringify(m.actions)}`);
  assert.ok(m.actions.some((a) => a.owner === 'Meera Nair' && /nozzle/i.test(a.task)));
  assert.ok(m.questions.some((q) => /client/.test(q.text)), `questions: ${JSON.stringify(m.questions)}`);
  assert.ok(!m.questions.some((q) => /isometrics/.test(q.text)), 'asking someone to do something is an action point, not an open question');
  assert.ok(!m.summary.some((p) => /hear me|good morning|bye/i.test(p.text)), 'small talk is left out');
  assert.equal(m.speakers[0].name, 'Vikram Shah');
});

test('writeMinutes: logged action points are not repeated as heard', () => {
  const lines = meeting();
  const m = writeMinutes({ title: 'Utilities review', startedAt: lines[0].at, endedAt: lines[16].at, lines, people, today, logged: [{ ref: 'AP-01', text: 'Update the isometrics and the MTO', owner: 'Ravi Kumar', due: '2026-12-04', done: false }] });
  assert.equal(m.actions.filter((a) => /isometrics/i.test(a.task)).length, 1);
  assert.equal(m.actions.find((a) => /isometrics/i.test(a.task))!.logged, 'AP-01');
});

test('writeMinutes: nothing said, nothing written', () => {
  const m = writeMinutes({ title: 'x', startedAt: 0, endedAt: 60_000, lines: [], today });
  assert.equal(m.empty, true);
});
