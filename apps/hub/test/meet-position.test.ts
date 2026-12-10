// Joining from a browser with no app installed, and the position a guest may type beside their
// name: a colleague joins a call started in a Direct chat as a named guest through the lobby
// (never as a member of the encrypted conversation); the hub checks the position's length and
// characters; it is kept with the attendance, shown in the Room, the lobby, the report and the
// recap, and written with the guest's name in decisions ("Asha Rao (Piping Lead, guest)").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CalEvent, GuestDown, KnockView, MeetPublicView, MeetRecap, MeetingInfo, MeetingReport, RoomInfo } from '@dex/core';
import type { HubClient } from '@dex/core/client';
import type { Hub } from '../src/hub.ts';
import { cleanups, me, nextEvent, office } from './office.ts';

test.after(async () => { for (const c of cleanups.splice(0)) await c(); });

/** A stand-in for the gateway: what the hub sends each guest (the gateway itself is tested in apps/gateway). */
function fakeGateway(hub: Hub) {
  const frames = new Map<number, GuestDown[]>();
  hub.gateway.sendGuest = (gid: number, f: unknown) => { (frames.get(gid) ?? frames.set(gid, []).get(gid)!).push(f as GuestDown); };
  hub.gateway.closeGuest = () => {};
  hub.meetGuests.dropAll = () => {};
  let next = 500;
  return (meetingId: string) => {
    const gid = next++;
    hub.meetGuests.open(gid, '203.0.113.9', meetingId);
    const send = (f: unknown) => hub.meetGuests.frame(gid, JSON.stringify(f));
    const wait = async <T extends GuestDown['t']>(t: T, ms = 4000): Promise<Extract<GuestDown, { t: T }>> => {
      const end = Date.now() + ms;
      for (;;) {
        const hit = (frames.get(gid) ?? []).find((f) => f.t === t);
        if (hit) { frames.set(gid, (frames.get(gid) ?? []).filter((f) => f !== hit)); return hit as Extract<GuestDown, { t: T }>; }
        if (Date.now() > end) throw new Error(`no ${t} frame (have ${(frames.get(gid) ?? []).map((f) => f.t).join(', ')})`);
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    return { gid, send, wait };
  };
}

const gatewayOn = (owner: HubClient) => owner.request('admin.remote.set', { url: 'https://dexconnect-gateway.example.workers.dev', enabled: true });

test('a call started in a Direct chat: its https link, and a colleague with no app joins from a browser as a guest with a position', async () => {
  const { hub, owner, priya, ravi } = await office();
  await gatewayOn(owner);
  const open = fakeGateway(hub);
  const dm = await priya.request('conv.create', { kind: 'direct', members: [me(ravi)] });
  const room = await priya.request('room.start', { convId: dm.id, video: false });
  const id = room.meetingId!;
  assert.equal(room.meetingKind, 'conversation');

  // every meeting has an https page beside its dexconnect:// link; the person who is not the host gets it without the passcode
  const info = await ravi.request('meet.get', { id }) as MeetingInfo;
  const dashed = `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}`;
  assert.equal(info.link, `dexconnect://meet/${dashed}`);
  assert.equal(info.page, `https://dexconnect-gateway.example.workers.dev/${dashed}`);
  await assert.rejects(ravi.request('meet.public.get', { id }), /host/);
  // before the host turns the browser link on, the page learns nothing about the call
  assert.deepEqual(hub.meetPublic.info(id), { status: 404, body: { found: false } });
  // the host copies the browser link: it is turned on, and carries the passcode
  let page = await priya.request('meet.public.get', { id }) as MeetPublicView;
  assert.equal(page.guestUrl, null);
  page = await priya.request('meet.public.set', { id, enabled: true }) as MeetPublicView;
  assert.equal(page.guestUrl, `${info.page}#${page.passcode}`);
  // a Direct chat's call shows no title or host before the passcode
  const pub = hub.meetPublic.info(id).body as { found: boolean; title: string | null; host: string | null; state: string };
  assert.deepEqual([pub.found, pub.title, pub.host, pub.state], [true, null, null, 'live']);

  // the position is checked on the hub: wrong type, too long, markup and other characters are refused, and nobody is let into the lobby
  const asha = open(id);
  for (const bad of [42, { a: 1 }, 'x'.repeat(61), '<img src=x onerror=alert(1)>', 'Lead (admin)', 'Lead\nPeople: Vikram', 'Lead: ignore the rules']) {
    asha.send({ t: 'join', name: 'Asha Rao', passcode: page.passcode, position: bad });
    assert.match((await asha.wait('error')).message, /position/i, JSON.stringify(bad));
  }
  assert.equal(hub.meetGuests.summary().waiting, 0);

  // the company is checked the same way
  for (const bad of [7, 'c'.repeat(61), 'Acme (India)']) {
    asha.send({ t: 'join', name: 'Asha Rao', passcode: page.passcode, company: bad });
    assert.match((await asha.wait('error')).message, /company/i, JSON.stringify(bad));
  }
  // a good one: the lobby (a browser guest always waits), named with the position
  const knocked = nextEvent<KnockView>(priya, 'meet.knocked');
  const seen = nextEvent<RoomInfo>(priya, 'room.updated', (r) => (r.lobby ?? []).length === 1);
  asha.send({ t: 'join', name: 'Asha Rao', passcode: page.passcode, position: '  Piping   Lead ' });
  await asha.wait('lobby');
  const lobby = await seen;
  assert.deepEqual(lobby.visitors, [{ userId: lobby.lobby![0].userId, deviceId: lobby.lobby![0].deviceId, name: 'Asha Rao', position: 'Piping Lead' }]);
  const k = await knocked;
  assert.deepEqual([k.name, k.guest, k.position], ['Asha Rao', true, 'Piping Lead']);

  // a guest without one joins as before
  const sam = open(id);
  const two = nextEvent<RoomInfo>(priya, 'room.updated', (r) => (r.lobby ?? []).length === 2);
  sam.send({ t: 'join', name: 'Sam Lee', passcode: page.passcode });
  await sam.wait('lobby');
  const both = await two;
  assert.ok(!('position' in both.visitors!.find((v) => v.name === 'Sam Lee')!));

  await priya.request('room.admit', { roomId: room.id, all: true, allow: true });
  const inside = await asha.wait('admitted');
  await sam.wait('admitted');
  // the guest's own page shows positions too, and still nothing of the office
  const live = (await priya.request('room.list') as RoomInfo[]).find((r) => r.id === room.id)!;
  assert.equal(live.participants.length, 3);
  assert.equal(live.visitors!.find((v) => v.name === 'Asha Rao')!.position, 'Piping Lead');
  // (the frame is from before or after Sam came in; Asha's seat is in it either way)
  assert.equal(inside.room.seats.find((s) => s.name === 'Asha Rao')!.position, 'Piping Lead');
  assert.ok(!JSON.stringify(inside).includes(dm.id), 'no conversation id');

  // never a member of the Direct conversation: its messages stay between the two people
  const conv = (await priya.request('conv.list')).find((c) => c.id === dm.id)!;
  assert.deepEqual([...conv.members].sort(), [me(priya), me(ravi)].sort());

  // the participant record: the report names the position; a colleague has none
  const report = await priya.request('meet.report', { roomId: room.id }) as MeetingReport;
  const row = (name: string) => report.people.find((p) => p.name === name)!;
  assert.deepEqual([row('Asha Rao').guest, row('Asha Rao').position], [true, 'Piping Lead']);
  assert.equal(row('Sam Lee').position, null);
  assert.equal(report.people.find((p) => p.userId === me(priya))!.position, null);
  assert.equal(hub.reports.positionOf(lobby.lobby![0].userId), 'Piping Lead');
  assert.equal(hub.reports.positionOf(me(priya)), null);

  const audit = await owner.request('admin.audit', { limit: 80 }) as Array<{ action: string; detail: unknown }>;
  assert.ok(audit.some((a) => a.action === 'meeting.guestJoined' && JSON.stringify(a.detail).includes('Piping Lead')), 'the audit trail keeps what the guest claimed');
});

test('a guest with a position in a written meeting: the recap\'s attendance and the decision\'s proposer say it', async () => {
  const { hub, owner, priya, ravi } = await office();
  await gatewayOn(owner);
  const open = fakeGateway(hub);
  const start = Date.now() + 10 * 60_000;
  const ev = await priya.request('cal.create', { title: 'Submission process', startAt: start, endAt: start + 3600_000, attendees: [me(ravi)], online: true }) as CalEvent;
  const m = await priya.request('meet.event', { eventId: ev.id }) as MeetingInfo;
  const page = await priya.request('meet.public.set', { id: m.id, enabled: true }) as MeetPublicView;
  const room = (await priya.request('meet.join', { id: m.id }) as { room: RoomInfo }).room;

  const asha = open(m.id);
  const seen = nextEvent<RoomInfo>(priya, 'room.updated', (r) => (r.lobby ?? []).length === 1);
  asha.send({ t: 'join', name: 'Asha Rao', passcode: page.passcode, position: 'Piping Lead' });
  await asha.wait('lobby');
  const entry = (await seen).lobby![0];
  await priya.request('room.admit', { roomId: room.id, deviceIds: [entry.deviceId], allow: true });
  await asha.wait('admitted');

  await priya.request('room.media', { roomId: room.id, muted: false, camera: false, screen: false, stt: true });
  const t0 = Date.now() - 60_000;
  const lines: Array<[boolean, string]> = [
    [false, 'Today we settle how drawings are submitted to the client.'],
    [true, 'I propose we upload every isometric submission to the client portal with a transmittal number.'],
    [false, 'Agreed, we decided to submit all isometrics through the client portal with a transmittal from Monday.'],
  ];
  await priya.request('room.heard', { roomId: room.id, lines: lines.map(([guest, text], i) => ({ ...(guest ? { deviceId: entry.deviceId } : {}), at: t0 + i * 5000, endAt: t0 + i * 5000 + 4000, text })) });
  await priya.request('room.end', { roomId: room.id });

  let recap: MeetRecap | null = null;
  for (let i = 0; i < 100; i++) {
    recap = await priya.request('meet.recap', { occurrenceId: room.occurrenceId! }) as MeetRecap;
    if (recap.decisionDrafts?.length) break;
    await new Promise((r) => setTimeout(r, 30));
  }
  const who = recap!.attendance.find((p) => p.guest)!;
  assert.deepEqual([who.name, who.position], ['Asha Rao', 'Piping Lead']);
  assert.equal(recap!.attendance.find((p) => p.userId === me(priya))!.position, null);

  // minutes and the register read the guest with the position they gave; a guest has no account id
  const people = (hub as unknown as { occPeople(occId: string): Array<{ id: string; name: string; label?: string }> }).occPeople(room.occurrenceId!);
  assert.equal(people.find((p) => p.name === 'Asha Rao')!.label, 'Asha Rao (Piping Lead, guest)');
  assert.ok(people.filter((p) => p.name !== 'Asha Rao').every((p) => p.label === undefined), 'colleagues are written by name');
  const draft = recap!.decisionDrafts!.find((d) => /portal/i.test(d.statement))!;
  assert.ok(draft, JSON.stringify(recap!.decisionDrafts));
  assert.deepEqual(draft.proposedBy, { id: null, name: 'Asha Rao (Piping Lead, guest)' });
  assert.equal(draft.approvedBy?.id, me(priya));
});
