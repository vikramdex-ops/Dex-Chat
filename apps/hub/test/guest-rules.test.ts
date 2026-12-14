// Every request and every event the hub knows has been ruled on for guests (src/guest-rules.ts).
// A new one that nobody classified fails here (and in the typecheck), so it cannot open the office
// to guests unnoticed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { GUEST_OPS, GUEST_EVENTS, guestEventRule, guestOp } from '../src/guest-rules.ts';

const core = new URL('../../../packages/core/src/', import.meta.url);
/** The names declared in every interface Ops / Events (and what they extend, such as NibOps). */
function declared(kind: 'Ops' | 'Events'): string[] {
  const out = new Set<string>();
  for (const f of fs.readdirSync(core).filter((x) => x.endsWith('.ts'))) {
    const src = ts.createSourceFile(f, fs.readFileSync(new URL(f, core), 'utf8'), ts.ScriptTarget.Latest, true);
    const walk = (n: ts.Node): void => {
      if (ts.isInterfaceDeclaration(n) && n.name.text.endsWith(kind)) for (const m of n.members) if (m.name) out.add((m.name as ts.StringLiteral).text ?? m.name.getText());
      ts.forEachChild(n, walk);
    };
    walk(src);
  }
  return [...out].sort();
}

const HOW = 'apps/hub/src/guest-rules.ts: say whether a guest may have it (when in doubt, not)';
test('every request is classified for guests', () => {
  const ops = declared('Ops');
  assert.ok(ops.length > 500, `${ops.length} requests found`);
  assert.deepEqual(ops.filter((o) => !Object.hasOwn(GUEST_OPS, o)), [], HOW);
  assert.deepEqual(Object.keys(GUEST_OPS).filter((o) => !ops.includes(o)), [], 'no longer a request');
});

test('every event is classified for guests', () => {
  const events = declared('Events');
  assert.ok(events.length > 100, `${events.length} events found`);
  assert.deepEqual(events.filter((e) => !Object.hasOwn(GUEST_EVENTS, e)), [], HOW);
  assert.deepEqual(Object.keys(GUEST_EVENTS).filter((e) => !events.includes(e)), [], 'no longer an event');
});

test('nothing of the Control room is for guests', () => {
  assert.deepEqual(Object.entries(GUEST_OPS).filter(([o, r]) => o.startsWith('admin.') && r !== false && typeof r !== 'string'), []);
  assert.deepEqual(Object.entries(GUEST_EVENTS).filter(([e, r]) => e.startsWith('admin.') && r !== false), []);
});

test('what is not in the tables is refused, whatever it is called', () => {
  for (const op of ['brand.new.op', 'toString', '__proto__', 'constructor', '', 7, null, undefined]) assert.ok('refuse' in guestOp(op), String(op));
  for (const e of ['brand.new', 'toString', '__proto__', 'constructor']) assert.equal(guestEventRule(e), false);
  assert.deepEqual(guestOp('admin.devices'), { refuse: 'Only administrators can do that.' });
});

// What a guest may ask for and hear, written out. Adding to it is a decision: check what the request answers for someone
// who shares one conversation with the office (and after they were taken out of it), then add its name here as well.
const OPS = `
  activity.list activity.tracks agenda.get ap.history ap.list board.create board.delete board.draw board.list board.open board.rename
  botflow.about botflow.act botflow.answer botflow.back botflow.cancel botflow.forget botflow.item botflow.list botflow.marks botflow.register
  botflow.resume botflow.sessions botflow.start botflow.tick botflow.withdraw cal.feed.get cal.feed.reset cal.feed.set cal.get cal.list
  cal.respond cal.venues conv.create conv.delivered conv.leave conv.list conv.markUnread conv.mute conv.notify conv.organise conv.read
  decision.answer decision.reset desk.saved directory.list e2e.addKeys e2e.keys e2e.publish emoji.list file.list form.respond links.discuss
  links.hide links.preview lounge.join lounge.list me.devices me.devices.remove me.idle me.profile me.toolNotices me.toolNotices.mute
  me.update meet.create meet.event meet.get meet.join meet.knocks meet.leaveLobby meet.minutes meet.recap meet.recapChat meet.recapFor
  meet.recent meet.thread meet.transcript meet.transcript.delete miniapp.bundle miniapp.state.get miniapp.state.set msg.at msg.delete msg.edit
  msg.forward msg.get msg.list msg.pin msg.pins msg.react msg.report msg.send msg.star note.delete note.get note.list note.save
  notify.keywords.get notify.keywords.set notify.missed notify.token org.get people.common ping point.join point.leave point.send point.set
  policy.get poll.close poll.create poll.vote push.active push.key push.status push.subscribe push.test push.unsubscribe rec.get rec.list
  refs.check refs.resolve refs.send relay.caps relay.close relay.connect relay.consume relay.produce relay.producers relay.resume
  relay.transport remind.create remind.delete remind.list remind.update remote.info room.admit room.askUnmute room.breakout.close
  room.breakout.move room.breakout.note room.breakout.open room.breakout.visit room.captions room.chat room.chatLog room.cohost
  room.control.ask room.control.grant room.control.refuse room.control.stop room.data room.decline room.end room.hand room.heard room.hold
  room.ice room.invite room.join room.leave room.list room.lock room.media room.missed room.mute room.react room.record room.remove
  room.signal room.speaking room.spotlight room.start room.write.answer sched.cancel sched.create sched.list sched.sendNow sched.update search
  sticker.list tags.top typing waiting.clear waiting.list waiting.mark waiting.notMine waiting.nudge waiting.question web.answer web.ask
  web.audience web.get web.hand web.handout.open web.leave web.list web.live web.poll.vote web.polls web.promoteAnswer web.questions web.react
  web.signal web.stream.chunk web.stream.status web.survey web.survey.answer web.vote web.watch`;
const EVENTS = `
  agenda.updated ap.assigned ap.updated board.op board.removed board.updated cal.invited cal.reminder cal.removed cal.updated conv.removed
  conv.updated delivered e2e.keysChanged:about emoji.updated lounge.updated lounge.where:about me.devicePaired meet.guestRefused meet.joined
  meet.knocked meet.knocks meet.lobby meet.minutesState meet.occurrence meeting.busy:about miniapp.state msg.new msg.removed msg.updated
  note.removed note.updated org.updated:cut point.data point.invite point.session policy.updated:cut presence:about read rec.removed
  rec.updated relay.producer relay.producerClosed relay.reset reminder.due reminder.removed reminder.updated room.breakoutNote room.busy:about
  room.caption room.chat room.controlAsk room.controlEnded room.controlRefused room.data room.ended room.moved room.muted room.reaction
  room.removed room.ring room.signal room.unmuteAsk room.updated room.write.declined sched.removed sched.updated star.updated sticker.updated
  typing user.added:about user.left:about user.updated:about waiting.changed web.demoted web.ended web.promote web.route web.signal
  web.streamStatus web.update web.viewers`;

test('what a guest may ask for, and hear, changes only on purpose', () => {
  const list = (s: string) => s.trim().split(/\s+/).sort();
  assert.deepEqual(Object.entries(GUEST_OPS).filter(([, r]) => r === true).map(([k]) => k).sort(), list(OPS));
  assert.deepEqual(Object.entries(GUEST_EVENTS).filter(([, r]) => r !== false).map(([k, r]) => (r === true ? k : `${k}:${r}`)).sort(), list(EVENTS));
});
