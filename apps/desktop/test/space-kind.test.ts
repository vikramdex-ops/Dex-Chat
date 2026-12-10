// The three kinds of Space (group, project group, meeting chat) come from one module; meeting chats
// are known by the names and topics the hub writes (apps/hub/src/meetings.ts, meet-threads.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobCode, jobCodeIn, kindLabel, kindTag, meetingSort, spaceKind } from '../src/renderer/chat/spaceKind.ts';

type C = Parameters<typeof spaceKind>[0];
const space = (name: string, topic: string | undefined, priv = true, everyone = false): C => ({ kind: 'space', name, topic, private: priv, everyone });

test('a Calendar meeting thread, by topic and by name', () => {
  const c = space('Site walk · meeting', 'Meeting thread: Site walk');
  assert.equal(spaceKind(c), 'meeting');
  assert.equal(meetingSort(c), 'thread');
  assert.equal(kindLabel(c), 'Meeting chat');
  assert.deepEqual(kindTag(c), { text: 'Meeting', code: false });
  // the topic edited since: the name still says it, with or without the " (2)" a taken name gets
  assert.equal(meetingSort(space('Site walk · meeting', 'Our notes')), 'thread');
  assert.equal(meetingSort(space('Site walk · meeting (3)', undefined)), 'thread');
});

test('a call’s chat, every name the hub gives it', () => {
  for (const [name, topic] of [
    ['Design review · 482-913-207', 'Meeting 482-913-207, started by Ravi Kumar'],
    ['Meeting 482-913-207', 'Meeting 482-913-207, started by Ravi Kumar'],
    ["Ravi Kumar's room", 'Meeting 482-913-207'],
    ['Weekly · 482-913-207', 'Meeting 482-913-207'],
  ]) {
    assert.equal(spaceKind(space(name, topic)), 'meeting', name);
    assert.equal(meetingSort(space(name, topic)), 'call', name);
  }
  // topic edited: the name alone
  for (const name of ['Design review · 482-913-207', 'Design review · 482-913-207 (2)', 'Design review · 482-913 482-913-207', "Ravi Kumar's room 482-913-207", 'Meeting 482-913-207', 'Meeting 482913207']) {
    assert.equal(meetingSort(space(name, 'Edited')), 'call', name);
  }
});

test('a webinar backstage', () => {
  const c = space('Launch talk · backstage', 'Webinar 482-913-207: the organiser and panelists');
  assert.equal(spaceKind(c), 'meeting');
  assert.equal(meetingSort(c), 'backstage');
  assert.equal(kindLabel(c), 'Webinar backstage');
  assert.deepEqual(kindTag(c), { text: 'Backstage', code: false });
  assert.equal(meetingSort(space('Launch talk · backstage', 'Edited')), 'backstage');
  assert.equal(meetingSort(space('Launch talk · backstage 482-913-207', '')), 'backstage');
});

test('a meeting chat with a job number stays a meeting chat, and carries the job number', () => {
  const c = space('P-12513 model review · 482-913-207', 'Meeting 482-913-207, started by Ravi Kumar');
  assert.equal(spaceKind(c), 'meeting');
  assert.equal(jobCode(c), 'P-12513');
  // its job number comes from the name, not the hub's topic
  assert.equal(jobCode(space('Model review · meeting', 'Meeting thread: Model review')), null);
});

test('the project number is the hub’s field when it sends one; the text is read only for a hub from before the field', () => {
  const named = { ...space('P12513 Piping', undefined, false), project: null };
  assert.equal(jobCode(named), null, 'the number was cleared: the name does not bring it back');
  assert.equal(spaceKind(named), 'group');
  const set = { ...space('Stress team', 'Weekly', false), project: 'P-12513' };
  assert.equal(jobCode(set), 'P-12513');
  assert.equal(spaceKind(set), 'project');
  assert.deepEqual(kindTag(set), { text: 'P-12513', code: true });
  assert.equal(jobCode({ ...space('Office', undefined, false, true), project: 'P-1' as string | null }), null);
});

test('project groups', () => {
  const c = space('P12513 Piping', undefined, false);
  assert.equal(spaceKind(c), 'project');
  assert.equal(jobCode(c), 'P12513');
  assert.equal(kindLabel(c), 'Project group');
  assert.deepEqual(kindTag(c), { text: 'P12513', code: true });
  assert.equal(spaceKind(space('Piping', 'Job J4410 isos', true)), 'project');
  assert.equal(jobCodeIn('Stress P-12'), 'P-12');
  assert.equal(jobCodeIn('Stress', ''), null);
});

test('groups: the Office, a private group named like a meeting, an open Space', () => {
  const office = space('Office', 'P-12513 everyone', false, true);
  assert.equal(spaceKind(office), 'group');
  assert.equal(jobCode(office), null);
  assert.equal(spaceKind(space('Budget meeting', 'Monthly numbers')), 'group');
  assert.equal(spaceKind(space('Budget meeting', 'Meeting minutes')), 'group');
  // an open Space is never a meeting chat, whatever its name
  assert.equal(spaceKind(space('Site walk · meeting', 'Meeting thread: Site walk', false)), 'group');
  const g = space('Lunch', undefined, false);
  assert.equal(kindLabel(g), 'Group');
  assert.equal(kindTag(g), null);
});

test('a Direct conversation has no kind', () => {
  const d: C = { kind: 'direct', name: undefined, topic: undefined, private: false, everyone: false };
  assert.equal(spaceKind(d), null);
  assert.equal(kindLabel(d), null);
  assert.equal(jobCode(d), null);
  assert.equal(meetingSort(d), null);
});
