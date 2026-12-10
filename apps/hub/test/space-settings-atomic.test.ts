// conv.settings is all or nothing: a refused field leaves every other field as it was, and is named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { office, me } from './office.ts';

test('a Space’s settings change together or not at all; the refused field is named', async () => {
  const { owner, priya, ravi } = await office();
  const sp = await priya.request('conv.create', { kind: 'space', name: 'Pipe rack', members: [me(ravi)] });
  const now = async () => { const c = (await priya.request('conv.list')).find((x) => x.id === sp.id)!; return [c.postPolicy, c.addPolicy, c.moderators]; };
  const before = await now();
  const ask = (d: Record<string, unknown>) => priya.request('conv.settings', { convId: sp.id, ...d } as never);

  // a value the hub does not know: nothing else in the request is saved
  await assert.rejects(ask({ postPolicy: 'moderators', addPolicy: 'nobody' }), /Nothing was changed: addPolicy/);
  await assert.rejects(ask({ addPolicy: 'moderators', postPolicy: 'owner' }), /Nothing was changed: postPolicy/);
  await assert.rejects(ask({ postPolicy: 'moderators', moderators: 'ravi' }), /Nothing was changed: moderators/);
  await assert.rejects(ask({ postPolicy: 'moderators', moderators: [me(ravi), 7] }), /Nothing was changed: moderators/);
  // someone who may not be an admin (not in the Space): the policies asked for with it are not saved either
  await assert.rejects(ask({ postPolicy: 'moderators', addPolicy: 'moderators', moderators: [me(owner)] }), /Only people in this Space/);
  assert.deepEqual(await now(), before);

  // all valid: all saved
  const after = await ask({ postPolicy: 'moderators', addPolicy: 'moderators', moderators: [me(ravi)] }) as { postPolicy: string; addPolicy: string; moderators: string[] };
  assert.deepEqual([after.postPolicy, after.addPolicy, after.moderators], ['moderators', 'moderators', [me(ravi)]]);
});
