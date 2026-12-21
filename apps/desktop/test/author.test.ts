// Whose name a message shows: the people list while its writer is there, the message's own word for it after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorOf } from '../src/renderer/chat/author.ts';

test('the writer\'s name stays on their messages after they have left', () => {
  const users = new Map([['u1', { displayName: 'Asha' }]]);
  assert.equal(authorOf({ authorId: 'u1' }, users), 'Asha');
  users.delete('u1');
  assert.equal(authorOf({ authorId: 'u1' }, users), 'Asha', 'a message loaded while they were there');
  assert.equal(authorOf({ authorId: 'u2', authorName: 'Ravi' }, users), 'Ravi', 'one loaded after');
  assert.equal(authorOf({ authorId: 'u3' }, users), undefined, 'an older hub says nothing');
});
