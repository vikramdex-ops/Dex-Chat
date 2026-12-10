// HubFinder: stopping it at an awkward moment must not throw from its timer (the desktop app's
// main process crashed with "Cannot read properties of null (reading 'send')").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { HubFinder } from '../src/discovery.ts';

type Inner = { socket: { send: (...a: unknown[]) => void } | null; timer: unknown };

test('a finder stopped while it probes does not throw', async () => {
  const f = new HubFinder({ port: 9, targets: ['127.0.0.1', '127.0.0.1', '127.0.0.1'], intervalMs: 60_000 });
  f.start();
  await wait(100);
  const inner = f as unknown as Inner;
  let sends = 0;
  // the first send ends with the finder stopped (a listener of its warning closes it, the app is quitting)
  inner.socket!.send = () => { sends++; f.stop(); };
  assert.doesNotThrow(() => f.probe());
  assert.equal(sends, 1, 'nothing more is sent once it is stopped');
  assert.doesNotThrow(() => f.probe(), 'a probe after stop does nothing');
});

test('a finder stopped before its socket is bound leaves no timer; a closed socket under a probe is not an error', async () => {
  const f = new HubFinder({ port: 9, targets: ['127.0.0.1'], intervalMs: 10 });
  f.start();
  f.stop();
  await wait(120);
  assert.equal((f as unknown as Inner).timer, null);

  const g = new HubFinder({ port: 9, targets: ['127.0.0.1', '127.0.0.1'], intervalMs: 60_000 });
  g.start();
  await wait(100);
  (g as unknown as Inner).socket!.send = () => { throw new Error('Not running'); };
  assert.doesNotThrow(() => g.probe());
  g.stop();
});
