// What a guest is offered (renderer/guest.ts) and how the web app speaks of the device it runs on
// (renderer/web-device.ts). The hub refuses a guest these things anyway (apps/hub): a control that can
// only answer "no" is not shown. e2e/guest-screens.mts walks the real screens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { commandsFor, lensesFor, mayOpen } from '../src/renderer/guest.ts';
import { deviceWord, pushLines, pushWords } from '../src/renderer/web-device.ts';

const src = (p: string) => fs.readFileSync(fileURLToPath(new URL(`../src/renderer/${p}`, import.meta.url)), 'utf8');

test('slash commands: a guest is offered only those the hub lets a guest use', () => {
  const all = [...src('chat/commands.ts').matchAll(/\{ command: '([a-z]+)', hint/g)].map((m) => ({ command: m[1] }));
  assert.ok(all.length >= 20, 'the built-in commands were found');
  assert.deepEqual(commandsFor(false, all), all, 'people in the office keep every command');
  assert.deepEqual(commandsFor(true, all).map((c) => c.command),
    ['remind', 'poll', 'call', 'video', 'schedule', 'status', 'here', 'headsdown', 'quiet', 'unlisted', 'me', 'shrug', 'help']);
});

test('a command the hub may add later is not offered to a guest until it is listed', () => {
  assert.deepEqual(commandsFor(true, [{ command: 'brandnew' }]), []);
});

test('lenses: no Notices for a guest, and the rest in the same order', () => {
  const ids = ['pulse', 'direct', 'spaces', 'desk', 'calendar', 'directory', 'meet', 'notices'].map((id) => ({ id }));
  assert.deepEqual(lensesFor(true, ids).map((l) => l.id), ['pulse', 'direct', 'spaces', 'desk', 'calendar', 'directory', 'meet']);
  assert.deepEqual(lensesFor(false, ids), ids);
  assert.equal(mayOpen(true, 'notices'), false);
  assert.equal(mayOpen(true, 'calendar'), true);
  assert.equal(mayOpen(false, 'notices'), true);
});

test('the web app names the device it really runs on', () => {
  assert.equal(deviceWord('iphone', ''), 'iPhone');
  assert.equal(deviceWord('ipad', ''), 'iPad');
  assert.equal(deviceWord('other', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0'), 'computer');
  assert.equal(deviceWord('other', 'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/140.0 Mobile Safari/537.36'), 'phone');
  assert.equal(deviceWord('other', 'Mozilla/5.0 (Linux; Android 15; SM-X710) Chrome/140.0 Safari/537.36'), 'tablet');
});

test('notification settings: iPhone wording only on an iPhone, iPad wording only on an iPad', () => {
  for (const word of ['computer', 'phone', 'tablet'] as const) {
    const said = [...Object.values(pushLines(word)), ...Object.values(pushWords(word))].join(' ');
    assert.doesNotMatch(said, /iPhone|iPad|iOS|Apple|Safari|Home Screen/, word);
    assert.match(said, new RegExp(`this ${word}`));
  }
  const ipad = [...Object.values(pushLines('iPad')), ...Object.values(pushWords('iPad'))].join(' ');
  assert.doesNotMatch(ipad, /iPhone/);
  assert.match(ipad, /iPad/);
  const iphone = [...Object.values(pushLines('iPhone')), ...Object.values(pushWords('iPhone'))].join(' ');
  assert.match(iphone, /Apple's push service/);
  assert.match(iphone, /iPhone does not let web apps ring in the background/);
});

test('the web app\'s own messages name no iPhone to someone on a computer', () => {
  const bridge = fs.readFileSync(fileURLToPath(new URL('../../web/src/bridge.ts', import.meta.url)), 'utf8');
  const said = [...bridge.matchAll(/'(?:[^'\\\n]|\\.)*iPhone(?:[^'\\\n]|\\.)*'/g)].map((m) => m[0]).filter((s) => s !== "'iPhone'");
  assert.deepEqual(said, []);
});

test('a screen that asks for what a guest is refused asks who is looking', () => {
  const needs: Array<[string, string]> = [
    ['views/Pairing.tsx', 'pair.create'], ['meet/Register.tsx', 'agenda.set'], ['meet/Capture.tsx', 'Log an action point'],
    ['meet/Recap.tsx', 'DraftCard'], ['meet/Recordings.tsx', 'rec.share'], ['meet/RecordingDone.tsx', 'keepOnHub'], ['rooms/Stage.tsx', 'askWrite'],
    ['views/Home.tsx', 'DayLogCard'], ['views/Search.tsx', 'notices'], ['views/ShareDialog.tsx', 'uploadFile'], ['chat/Whiteboard.tsx', 'Post as image'],
    ['chat/Viewer.tsx', 'Mark up'], ['views/People.tsx', 'Org chart'], ['views/Desk.tsx', 'MyBots'], ['chat/extras.tsx', 'forUserId'], ['App.tsx', 'helpCommands()'],
  ];
  const deaf = needs.filter(([f, what]) => { const s = src(f); assert.ok(s.includes(what), `${f} still has ${what}`); return !/amGuest\(|=== 'guest'|!== 'guest'/.test(s); }).map(([f]) => f);
  assert.deepEqual(deaf, []);
});
