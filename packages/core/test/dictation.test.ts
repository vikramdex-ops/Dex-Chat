// The cases from Hex's own tests (src/dictation/spoken_formatting.rs, filler_words.rs), so the port behaves the same.
import test from 'node:test';
import assert from 'node:assert/strict';
import { removeFillers, spokenFormatting } from '../src/dictation.ts';

test('spoken formatting: breaks', () => {
  assert.equal(spokenFormatting('Hello. New line. Next'), 'Hello.\nNext');
  assert.equal(spokenFormatting('One. New paragraph. Two.'), 'One.\n\nTwo.');
  assert.equal(spokenFormatting('one, line break, two'), 'one\ntwo');
  assert.equal(spokenFormatting('a NEW LINE new line b'), 'a\n\nb');
});

test('spoken formatting: quotes', () => {
  assert.equal(spokenFormatting('He said open quote hi close quote.'), 'He said "hi".');
  assert.equal(spokenFormatting('He said, Open quote, hello, close quote, and left.'), 'He said, "hello", and left.');
  assert.equal(spokenFormatting('open quote yes close quote then'), '"yes" then');
  assert.equal(spokenFormatting('He said quote hello unquote.'), 'He said "hello".');
  assert.equal(spokenFormatting('Quote, something, unquote, and more'), '"something", and more');
  assert.equal(spokenFormatting('open quote a close quote and quote b unquote'), '"a" and "b"');
  for (const t of ['Can I get a quote for this', 'quote unquote experts', 'an unquote alone', 'quotes and quoted text unquoted', 'newline and new liner']) assert.equal(spokenFormatting(t), t);
});

test('filler words', () => {
  const cases: Array<[string, string]> = [
    ['So, um, we should go.', 'So, we should go.'], ['I think uh we should go.', 'I think we should go.'], ['I think, um.', 'I think.'],
    ['Well umm... maybe', 'Well maybe'], ['It was, er, erm, fine', 'It was, fine'], ['Done, uh', 'Done'], ['(um, aside)', '(aside)'],
    ['Um, so I think', 'So I think'], ['Uh, um, okay', 'Okay'], ['First line.\nUm, second', 'First line.\nSecond'], ['one um\ntwo', 'one\ntwo'],
  ];
  for (const [a, b] of cases) assert.equal(removeFillers(a), b, a);
  for (const t of ['umbrella ahead error', 'Uhura said uh-huh', 'ER is open']) assert.equal(removeFillers(t), t);
});

test('learning from corrections: sound-alike single words only', async () => {
  const { correctionsIn } = await import('../src/dictation.ts');
  assert.deepEqual(correctionsIn('Mira will check the nozzle loads', 'Meera will check the nozzle loads'), [['Mira', 'Meera']]);
  assert.deepEqual(correctionsIn('send it to fst p12513 today', 'send it to FST/P12513 today').length, 0, 'two words into one is not learnt');
  assert.deepEqual(correctionsIn('Ravi will send it Monday', 'Ravi will send it Friday'), [], 'a change of mind is not a correction');
  assert.deepEqual(correctionsIn('the cooling water header', 'the cooling water header is fine'), []);
});
