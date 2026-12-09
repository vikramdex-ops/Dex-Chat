import test from 'node:test';
import assert from 'node:assert/strict';
import { Segmenter, onceOnly, worthKeeping } from '../src/renderer/speech/segment.ts';
import { voicesToWrite } from '../src/renderer/speech/meeting-voices.ts';

const piece = (amp: number) => Float32Array.from({ length: 1600 }, (_, i) => amp * Math.sin(i / 3));

test('a stretch of speech starts with its lead-in and ends after most of a second of quiet', () => {
  const s = new Segmenter();
  const out = [];
  let t = 0;
  for (let i = 0; i < 20; i++) { const r = s.push(piece(0.001), (t += 100)); if (r) out.push(r); }
  for (let i = 0; i < 25; i++) { const r = s.push(piece(0.2), (t += 100)); if (r) out.push(r); }
  for (let i = 0; i < 15; i++) { const r = s.push(piece(0.001), (t += 100)); if (r) out.push(r); }
  assert.equal(out.length, 1);
  const secs = out[0].pcm.length / 16000;
  assert.ok(secs >= 2.5 && secs <= 3.3, `about 2.5 s of speech plus a lead-in and a short tail, got ${secs}`);
});

test('a long talk is cut by 20 s and goes on; a cough is not speech', () => {
  const s = new Segmenter();
  const out = [];
  let t = 0;
  for (let i = 0; i < 5; i++) s.push(piece(0.001), (t += 100));
  for (let i = 0; i < 300; i++) { const r = s.push(piece(i % 70 === 0 ? 0.01 : 0.2), (t += 100)); if (r) out.push(r); }
  const last = s.flush(t);
  if (last) out.push(last);
  assert.ok(out.length >= 2, 'cut into pieces');
  assert.ok(out.every((o) => o.pcm.length / 16000 <= 20.01));
  const c = new Segmenter();
  for (let i = 0; i < 10; i++) c.push(piece(0.001), i * 100);
  c.push(piece(0.3), 1100); c.push(piece(0.3), 1200);
  let r = null;
  for (let i = 0; i < 12; i++) r = c.push(piece(0.001), 1300 + i * 100) ?? r;
  assert.equal(r, null, 'two loud pieces are too short to keep');
});

test('noise words and scraps are not kept', () => {
  assert.equal(worthKeeping('Thank you.', 900), false);
  assert.equal(worthKeeping('W', 2000), false);
  assert.equal(worthKeeping('the the the the the the', 4000), false);
  assert.equal(worthKeeping('Check the nozzle loads.', 2000), true);
});

test('a phrase the model repeats three or more times in a row is written once', () => {
  assert.equal(onceOnly("You know, I'm good at it, man. I'm good at it. I'm good at it. I'm good at it. I'm good at it."), "You know, I'm good at it, man. I'm good at it.");
  assert.equal(onceOnly('okay okay okay okay then we move the pump skid'), 'okay then we move the pump skid');
  assert.equal(onceOnly('No, no, that is very, very tight.'), 'No, no, that is very, very tight.');
  assert.equal(onceOnly('Check the nozzle loads on the pump and then check the nozzle loads on the vessel.'), 'Check the nozzle loads on the pump and then check the nozzle loads on the vessel.');
  assert.equal(onceOnly('10 10 10 inch schedule 40'), '10 inch schedule 40');
  assert.equal(onceOnly('I am going to get up tomorrow. I am going to get up tomorrow.'), 'I am going to get up tomorrow.');
  assert.equal(onceOnly("It's a very beautiful place. It's a beautiful place. It's a beautiful place."), "It's a very beautiful place. It's a beautiful place.");
  assert.equal(onceOnly('pump skid, pump skid layout'), 'pump skid, pump skid layout');
});

test('the scribe: the lowest writing device covers those who cannot write', () => {
  const room = { participants: [
    { deviceId: 'b', stt: true }, { deviceId: 'a', stt: true }, { deviceId: 'g', stt: false }, { deviceId: 'h', stt: false, held: true },
  ] } as never;
  assert.deepEqual(voicesToWrite(room, 'a', true), ['a', 'g']);
  assert.deepEqual(voicesToWrite(room, 'b', true), ['b']);
  assert.deepEqual(voicesToWrite(room, 'c', false), []);
});
