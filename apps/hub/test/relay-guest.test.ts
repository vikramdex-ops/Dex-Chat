// A guest in a large Room (through the hub's relay) gets the media of people who join after them, with the
// real mediasoup worker: the track is announced to them, they can play it, and they hear when it ends.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIdentity } from '@dex/core';
import { HubClient } from '@dex/core/client';
import { office, until, me, nextEvent, cleanups } from './office.ts';
import { workerBin } from '../src/relay.ts';

const skip = workerBin() ? false : 'the mediasoup worker is not installed here';
const opus = (ssrc: number) => ({ codecs: [{ mimeType: 'audio/opus', payloadType: 111, clockRate: 48000, channels: 2, parameters: {} }], encodings: [{ ssrc }], headerExtensions: [], rtcp: { cname: `c${ssrc}` } });

test('a guest in a large Room can play someone who joins later', { skip }, async () => {
  const { hub, owner, priya, ravi } = await office();
  const extra: HubClient[] = [];
  for (let i = 0; i < 7; i++) {
    const identity = createIdentity();
    const c = new HubClient({ identity, account: { username: `p${i}`, domain: 'DEX', displayName: `Person ${i}`, hostname: `p${i}-pc` } });
    cleanups.push(() => c.disconnect());
    c.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
    await until(c, (s) => s.kind === 'pending' || s.kind === 'ready');
    await owner.request('admin.decide', { deviceId: identity.deviceId, approve: true });
    await until(c, (s) => s.kind === 'ready');
    extra.push(c);
  }
  const guest = extra[6];
  const big = await owner.request('conv.create', { kind: 'space', name: 'All hands', members: [me(priya), me(ravi), ...extra.map(me)] });
  await owner.request('admin.setRole', { userId: me(guest), role: 'guest' });
  await until(guest, (s) => s.kind === 'ready' && s.session.me.role === 'guest');
  // a role change takes a person out of open Spaces: the office adds them again, on purpose
  await owner.request('conv.addMembers', { convId: big.id, userIds: [me(guest)] }).catch(() => {});
  const r = await owner.request('room.start', { convId: big.id, video: false });
  assert.equal(r.mode, 'relay');
  await hub.relay.warm();
  await guest.request('room.join', { roomId: r.id });
  const { rtpCapabilities } = await guest.request('relay.caps', { roomId: r.id }) as any;
  const recv = await guest.request('relay.transport', { roomId: r.id, direction: 'recv' }) as any;

  // later, someone else comes in and speaks
  await ravi.request('room.join', { roomId: r.id });
  const up = await ravi.request('relay.transport', { roomId: r.id, direction: 'send' }) as any;
  const heard = nextEvent<any>(guest, 'relay.producer');
  const { id } = await ravi.request('relay.produce', { roomId: r.id, transportId: up.id, kind: 'audio', source: 'mic', rtpParameters: opus(1111) } as never) as any;
  assert.deepEqual(await heard, { roomId: r.id, producerId: id, userId: me(ravi), deviceId: ravi.session!.deviceId, kind: 'audio', source: 'mic' });
  const c = await guest.request('relay.consume', { roomId: r.id, transportId: recv.id, producerId: id, rtpCapabilities } as never) as any;
  assert.equal(c.kind, 'audio');
  assert.equal(c.producerId, id);
  const closed = nextEvent<any>(guest, 'relay.producerClosed');
  await ravi.request('room.leave', { roomId: r.id });
  assert.equal((await closed).producerId, id);
});
