// What a guest may ask the hub for, and what the hub may tell them. One place decides for every
// request and every event, so something new is closed to guests until someone opens it here: both
// tables are typed over all of them, and test/guest-rules.test.ts fails on one that is missing.
// The modules keep their own checks behind this (a Space's members, a meeting's host, ...).
//
// "Guest" here is the role: a person badged Client is a guest too. Someone in a meeting from a browser
// (meet-guests.ts) is no one on the hub and never comes through here.
import type { EventName, OfficePolicy, OpName, OrgInfo, PublicUser } from '@dex/core';

/**
 * Who an event is for. There is no default: whoever sends one says it.
 * - staff: everyone signed in who is not a guest
 * - admins: administrators
 * - everyone: guests as well (GUEST_EVENTS still decides whether, and how much, reaches them)
 * - { about }: everyone in the office, and the guests who share a conversation with that person
 * - { user }: that person's own devices
 */
export type Audience = 'staff' | 'admins' | 'everyone' | { about: string } | { user: string };

/** An empty answer: apps ask for these as they start, and a guest must not see an error for it. */
const quiet = (answer: unknown) => ({ answer });
/** true: passed on (the module still checks); a text: refused with it; false: refused; an answer: that, and nothing is asked. */
export type GuestOpRule = boolean | string | { answer: unknown };

export const REFUSED = 'This is for people in the office.';
const ADMINS = 'Only administrators can do that.';
const AGENDA = 'Guests cannot change the agenda.';
const ACTIONS = 'Only members of the office log action points.';
const BOTS = 'Guests cannot make bots.';
const BOT_JOBS = 'Guests cannot schedule bots.';
const BOT_NET = 'Guests cannot see the bot network.';
const GONE = 'Conversation not found.';
const SPACES = 'Guests cannot create Spaces.';
const OWNERS = 'Only the person who created this Space, its moderators or an administrator can change it.';
const EMOJI = 'Only members of the office can add emoji.';
const FLOWS = 'Guests cannot create automations.';
const GROUPS = 'Only people from the office can do that.';
const INVITES = 'Only people in the office can do that.';
const HELP = 'Ask the person who invited you for help.';
const NIB = 'Nib keeps day sheets for members of the office.';
const NOTICES = 'The notice board is for the office’s own people.';
const RECORDINGS = 'Only members of the office keep recordings on the hub.';
const FLOOR = 'The floor plan is for people in the office.';
const MEMBERS = 'Only members of the office can do that.';
const DAY_LOG = 'The day log is for members of the office.';
const ZOHO = 'Zoho Calendar is for members of the office.';

export const GUEST_OPS: Record<OpName, GuestOpRule> = {
  'action.run': false,
  'actions.list': quiet([]),
  'activity.list': true, 'activity.tracks': true,
  'admin.ai.download': false, 'admin.ai.folder': false, 'admin.ai.get': false, 'admin.ai.pc': false, 'ai.pc.state': { answer: { on: false } }, 'ai.pc.answer': false, 'admin.ai.remove': false, 'admin.audit': false, 'admin.backup.get': false,
  'admin.backup.run': false, 'admin.backup.set': false, 'admin.botflows.enable': false, 'admin.botflows.list': false, 'admin.botflows.remove': false,
  'admin.botflows.review': false, 'admin.botflows.save': false, 'admin.botjob.holidays': false, 'admin.bots': false, 'admin.bots.commands': false,
  'admin.bots.create': false, 'admin.bots.leave': false, 'admin.bots.notices': false, 'admin.bots.revoke': false, 'admin.cal.deleteVenue': false,
  'admin.cal.saveVenue': false, 'admin.cloudflare.choose': false, 'admin.cloudflare.forget': false, 'admin.cloudflare.get': false,
  'admin.cloudflare.retry': false, 'admin.cloudflare.start': false, 'admin.cloudflare.update': false, 'admin.compliance.conversations': false,
  'admin.compliance.export': false, 'admin.compliance.get': false, 'admin.compliance.hold': false, 'admin.compliance.release': false,
  'admin.compliance.setPolicy': false, 'admin.decide': false, 'admin.devices': false, 'admin.emoji.add': false, 'admin.emoji.remove': false,
  'admin.flows.settings': false, 'admin.groups.archive': false, 'admin.groups.list': false, 'admin.groups.nudge': false, 'admin.guests.end': false,
  'admin.guests.extend': false, 'admin.guests.invite': false, 'admin.guests.invites': false, 'admin.guests.list': false,
  'admin.guests.revokeInvite': false, 'admin.help.staff': false, 'admin.hooks.create': false, 'admin.hooks.list': false, 'admin.hooks.revoke': false,
  'admin.hubUpdate.get': false, 'admin.hubUpdate.now': false, 'admin.hubUpdate.retry': false, 'admin.hubUpdate.set': false, 'admin.ice.get': false,
  'admin.ice.set': false, 'admin.lines.add': false, 'admin.lines.remove': false, 'admin.links.get': false, 'admin.links.set': false,
  'admin.machine.remove': false, 'admin.meetings.usage': false, 'admin.miniapps.enable': false, 'admin.miniapps.list': false,
  'admin.miniapps.review': false, 'admin.miniapps.source': false, 'admin.miniapps.upload': false, 'admin.nib.firstweek': false,
  'admin.nib.get': false, 'admin.nib.preview': false, 'admin.nib.set': false, 'admin.notices.export': false, 'admin.notices.get': false,
  'admin.notices.import': false, 'admin.notices.pinned': false, 'admin.notices.removeDesk': false, 'admin.notices.setDesk': false,
  'admin.notices.setRetention': false, 'admin.offboard.list': false, 'admin.offboard.preview': false, 'admin.offboard.reactivate': false,
  'admin.offboard.run': false, 'admin.one.adopt': false, 'admin.one.get': false, 'admin.one.release': false, 'admin.one.send': false,
  'admin.one.set': false, 'admin.one.test': false, 'admin.org.deleteDepartment': false, 'admin.org.import': false, 'admin.org.saveDepartment': false,
  'admin.org.saveFields': false, 'admin.org.setProfile': false, 'admin.policy.set': false, 'admin.remote.get': false, 'admin.remote.set': false,
  'admin.reports.list': false, 'admin.reports.resolve': false, 'admin.revoke': false, 'admin.seating.managers': false,
  'admin.setGuestInviter': false, 'admin.setRole': false, 'admin.setup.report': false, 'admin.sheets.discover': false, 'admin.sheets.get': false,
  'admin.sheets.set': false, 'admin.sheets.test': false, 'admin.updates': false, 'admin.usage': false, 'admin.zoho.get': false,
  'admin.zoho.set': false,
  'agenda.get': true,
  'agenda.set': AGENDA, 'agenda.tick': AGENDA,
  'ap.history': true, 'ap.list': true,
  'ap.create': ACTIONS, 'ap.update': ACTIONS,
  'board.create': true, 'board.delete': true, 'board.draw': true, 'board.list': true, 'board.open': true, 'board.rename': true,
  'botflow.about': true, 'botflow.act': true, 'botflow.answer': true, 'botflow.back': true, 'botflow.cancel': true, 'botflow.forget': true,
  'botflow.item': true, 'botflow.list': true, 'botflow.marks': true, 'botflow.register': true, 'botflow.resume': true, 'botflow.sessions': true,
  'botflow.start': true, 'botflow.tick': true, 'botflow.withdraw': true,
  'botflow.mine': quiet([]),
  'botflow.definition': BOTS, 'botflow.delete': BOTS, 'botflow.make': BOTS, 'botflow.offer': BOTS, 'botflow.stats': BOTS, 'botflow.status': BOTS,
  'botflow.takeover': false,
  'botjob.calendar': BOT_JOBS, 'botjob.history': BOT_JOBS, 'botjob.run': BOT_JOBS, 'botjob.set': BOT_JOBS, 'botjob.sheet': BOT_JOBS,
  'botnet.edge': BOT_NET, 'botnet.map': BOT_NET, 'botnet.retry': BOT_NET, 'botnet.skills': BOT_NET, 'botnet.try': BOT_NET,
  'cal.feed.get': true, 'cal.feed.reset': true, 'cal.feed.set': true, 'cal.get': true, 'cal.list': true, 'cal.respond': true, 'cal.venues': true,
  'cal.busy': false, 'cal.cancel': false, 'cal.update': false,
  'cal.create': 'Only members of the office can create meetings.',
  'cmd.list': quiet([]),
  'cmd.run': false,
  'conv.create': true, 'conv.delivered': true, 'conv.leave': true, 'conv.list': true, 'conv.markUnread': true, 'conv.mute': true,
  'conv.notify': true, 'conv.organise': true, 'conv.read': true,
  'conv.browse': quiet([]), 'conv.deleted.list': quiet([]),
  'conv.addMembers': 'Guests cannot add people.',
  'conv.archive': 'Only the owner of this Space or an administrator can archive it.',
  'conv.delete': 'Only the owner of this Space or an administrator can delete it.',
  'conv.deleted.files': GONE, 'conv.deleted.messages': GONE, 'conv.restore': GONE,
  'conv.fork': SPACES, 'conv.toSpace': SPACES,
  'conv.join': 'Guests can only use the Spaces they were invited to.',
  'conv.removeMember': OWNERS, 'conv.settings': OWNERS, 'conv.update': OWNERS,
  'conv.transfer': false,
  'dec.drafts': quiet({ drafts: [] }),
  'dec.list': quiet({ decisions: [], next: null }),
  'dec.dismiss': false, 'dec.get': false, 'dec.record': false, 'dec.update': false,
  'decision.answer': true, 'decision.reset': true,
  'decision.close': false, 'decision.results': false,
  'decision.create': 'Guests cannot start Decisions.',
  'desk.saved': true,
  'directory.list': true,
  'directory.left': quiet([]),
  'e2e.addKeys': true, 'e2e.keys': true, 'e2e.publish': true,
  'emoji.list': true,
  'emoji.add': EMOJI, 'emoji.remove': EMOJI,
  'file.list': true,
  'file.setText': false,
  'flow.list': quiet([]),
  'flow.delete': FLOWS, 'flow.enable': FLOWS, 'flow.save': FLOWS,
  'flow.runs': 'That rule no longer exists.',
  'flow.test': 'Guests cannot test automations.',
  'form.respond': true,
  'form.close': false, 'form.responses': false,
  'form.create': 'Guests cannot create forms.',
  'graph.answer': false, 'graph.ask': false,
  'group.desk': quiet({ requests: [], suggestions: [] }),
  'group.findable': quiet([]), 'group.templates.list': quiet([]),
  'group.forProject': quiet({ groups: [], people: [] }),
  'group.create': GROUPS, 'group.duplicate': GROUPS, 'group.join.ask': GROUPS, 'group.join.decide': GROUPS, 'group.join.withdraw': GROUPS,
  'group.links.add': GROUPS, 'group.links.remove': GROUPS, 'group.links.update': GROUPS, 'group.suggestion.answer': GROUPS,
  'group.templates.remove': GROUPS, 'group.templates.save': GROUPS,
  'guests.can': quiet({ direct: false, anySpace: false }),
  'guests.end': INVITES, 'guests.forConv': INVITES, 'guests.inviteDirect': INVITES, 'guests.inviteToSpace': INVITES, 'guests.mine': INVITES,
  'guests.revokeInvite': INVITES,
  'help.live': quiet([]), 'help.mine': quiet([]), 'help.staff': quiet([]),
  'help.ask': HELP, 'help.attach': HELP, 'help.close': HELP, 'help.connect': HELP, 'help.consent': HELP, 'help.create': HELP, 'help.device': HELP,
  'help.drop': HELP, 'help.get': HELP, 'help.note': HELP, 'help.privacy': HELP, 'help.queue': HELP, 'help.rate': HELP, 'help.release': HELP,
  'help.reopen': HELP, 'help.session.end': HELP, 'help.session.join': HELP, 'help.session.start': HELP, 'help.take': HELP,
  'lines.office': quiet([]),
  'links.discuss': true, 'links.hide': true, 'links.preview': true,
  'links.drives.of': 'Network drives are only shown to members of the office.',
  'links.drives.set': 'Only members of the office share their network drives.',
  'lounge.join': true, 'lounge.list': true,
  'lounge.presence': quiet([]),
  'lounge.archive': false, 'lounge.create': false, 'lounge.rename': false,
  'machine.list': quiet([]), 'machine.mine': quiet([]),
  'machine.ack': false, 'machine.connect': false, 'machine.end': false, 'machine.input': false, 'machine.privacy': false, 'machine.sas': false,
  'machine.view': false,
  'me.devices': true, 'me.devices.remove': true, 'me.idle': true, 'me.profile': true, 'me.toolNotices': true, 'me.toolNotices.mute': true,
  'me.update': true,
  'meet.create': true, 'meet.event': true, 'meet.get': true, 'meet.join': true, 'meet.knocks': true, 'meet.leaveLobby': true, 'meet.minutes': true,
  'meet.recap': true, 'meet.recapChat': true, 'meet.recapFor': true, 'meet.recent': true, 'meet.thread': true, 'meet.transcript': true,
  'meet.transcript.delete': true,
  'meet.suggestions': quiet({ suggestions: [] }),
  'meet.followup': false, 'meet.followup.create': false, 'meet.followup.dismiss': false, 'meet.guestLink': false, 'meet.knock.answer': false,
  'meet.minutes.redo': false, 'meet.noteTaker': false, 'meet.personal': false, 'meet.personal.slug': false, 'meet.public.get': false,
  'meet.public.set': false, 'meet.report': false, 'meet.settings': false, 'meet.slug.check': false, 'meet.suggestion.answer': false,
  'miniapp.bundle': true, 'miniapp.state.get': true, 'miniapp.state.set': true,
  'miniapp.list': quiet([]),
  'miniapp.add': 'Only members of the office can add tools.',
  'msg.at': true, 'msg.delete': true, 'msg.edit': true, 'msg.forward': true, 'msg.get': true, 'msg.list': true, 'msg.pin': true, 'msg.pins': true,
  'msg.react': true, 'msg.report': true, 'msg.send': true, 'msg.star': true,
  'nib.ack': NIB, 'nib.card': NIB, 'nib.cover.take': NIB, 'nib.day': NIB, 'nib.firstweek.did': NIB, 'nib.firstweek.skip': NIB,
  'nib.holidays.read': NIB, 'nib.holidays.register': NIB, 'nib.item.delete': NIB, 'nib.item.save': NIB, 'nib.leave': NIB, 'nib.leave.cancel': NIB,
  'nib.leave.plan': NIB, 'nib.me': NIB, 'nib.one.cancel': NIB, 'nib.one.day': NIB, 'nib.one.decide': NIB, 'nib.one.leave': NIB, 'nib.one.link': NIB,
  'nib.one.office': NIB, 'nib.one.permission': NIB, 'nib.one.signin': NIB, 'nib.one.today': NIB, 'nib.sheet': NIB, 'nib.sheets.ask': NIB,
  'nib.start': NIB, 'nib.welcome.seen': NIB, 'nib.wrap': NIB,
  'note.delete': true, 'note.get': true, 'note.list': true, 'note.save': true,
  'notices.list': quiet({ notices: [], desks: [], canIssue: [], banner: null, canUrgent: false }),
  'notices.ack': NOTICES, 'notices.acks': NOTICES, 'notices.answer': NOTICES, 'notices.ask': NOTICES, 'notices.discard': NOTICES,
  'notices.dismiss': NOTICES, 'notices.emailCopy': NOTICES, 'notices.get': NOTICES, 'notices.issue': NOTICES, 'notices.remind': NOTICES,
  'notices.save': NOTICES, 'notices.search': NOTICES, 'notices.seen': NOTICES, 'notices.withdraw': NOTICES,
  'notify.keywords.get': true, 'notify.keywords.set': true, 'notify.missed': true, 'notify.token': true,
  'org.get': true,
  'pair.create': 'Guests add devices through an invite from an administrator.',
  'people.common': true,
  'people.spaces': quiet({ spaces: [] }),
  ping: true,
  'point.join': true, 'point.leave': true, 'point.send': true, 'point.set': true,
  'policy.get': true,
  'poll.close': true, 'poll.create': true, 'poll.vote': true,
  'push.active': true, 'push.key': true, 'push.status': true, 'push.subscribe': true, 'push.test': true, 'push.unsubscribe': true,
  'reactions.insights': false,
  'rec.get': true, 'rec.list': true,
  'rec.begin': RECORDINGS, 'rec.chunk': RECORDINGS, 'rec.finish': RECORDINGS,
  'rec.delete': false, 'rec.share': false, 'rec.status': false, 'rec.title': false,
  'refs.check': true, 'refs.resolve': true, 'refs.send': true,
  'relay.caps': true, 'relay.close': true, 'relay.connect': true, 'relay.consume': true, 'relay.produce': true, 'relay.producers': true,
  'relay.resume': true, 'relay.transport': true,
  'remind.create': true, 'remind.delete': true, 'remind.list': true, 'remind.update': true,
  'remote.info': true,
  'room.admit': true, 'room.askUnmute': true, 'room.breakout.close': true, 'room.breakout.move': true, 'room.breakout.note': true,
  'room.breakout.open': true, 'room.breakout.visit': true, 'room.captions': true, 'room.chat': true, 'room.chatLog': true, 'room.cohost': true,
  'room.control.ask': true, 'room.control.grant': true, 'room.control.refuse': true, 'room.control.stop': true, 'room.data': true,
  'room.decline': true, 'room.end': true, 'room.hand': true, 'room.heard': true, 'room.hold': true, 'room.ice': true, 'room.invite': true,
  'room.join': true, 'room.leave': true, 'room.list': true, 'room.lock': true, 'room.media': true, 'room.missed': true, 'room.mute': true,
  'room.react': true, 'room.record': true, 'room.remove': true, 'room.signal': true, 'room.speaking': true, 'room.spotlight': true,
  'room.start': true, 'room.write.answer': true,
  'room.write.ask': false,
  'sched.cancel': true, 'sched.create': true, 'sched.list': true, 'sched.sendNow': true, 'sched.update': true,
  search: true,
  'seating.apply': FLOOR, 'seating.book': FLOOR, 'seating.claim': FLOOR, 'seating.discard': FLOOR, 'seating.draft': FLOOR, 'seating.flow': FLOOR,
  'seating.get': FLOOR, 'seating.importMatch': FLOOR, 'seating.importProfiles': FLOOR, 'seating.layout': FLOOR, 'seating.rev': FLOOR,
  'seating.seen': FLOOR, 'seating.underlay': FLOOR, 'seating.underlayImage': FLOOR, 'seating.undo': FLOOR,
  'speech.vocabulary': quiet({ words: [] }),
  'sticker.list': true,
  'sticker.add': MEMBERS, 'sticker.remove': MEMBERS,
  'tags.top': true,
  typing: true,
  'waiting.clear': true, 'waiting.list': true, 'waiting.mark': true, 'waiting.notMine': true, 'waiting.nudge': true, 'waiting.question': true,
  'web.answer': true, 'web.ask': true, 'web.audience': true, 'web.get': true, 'web.hand': true, 'web.handout.open': true, 'web.leave': true,
  'web.list': true, 'web.live': true, 'web.poll.vote': true, 'web.polls': true, 'web.promoteAnswer': true, 'web.questions': true, 'web.react': true,
  'web.signal': true, 'web.stream.chunk': true, 'web.stream.status': true, 'web.survey': true, 'web.survey.answer': true,
  'web.vote': true, 'web.watch': true,
  'web.create': false, 'web.decide': false, 'web.demote': false, 'web.ffmpeg': false, 'web.followup': false, 'web.handout.add': false,
  'web.handout.remove': false, 'web.mail': false, 'web.moderate': false, 'web.poll.close': false, 'web.poll.launch': false, 'web.promote': false,
  'web.registrants': false, 'web.report': false, 'web.state': false, 'web.stream.set': false, 'web.stream.start': false, 'web.stream.stop': false, 'web.update': false,
  'widgets.list': quiet([]),
  'work.team': quiet([]),
  'work.break': DAY_LOG, 'work.checkIn': DAY_LOG, 'work.checkOut': DAY_LOG, 'work.report': DAY_LOG, 'work.setMode': DAY_LOG,
  'zoho.calendar.set': ZOHO, 'zoho.connect.finish': ZOHO, 'zoho.connect.start': ZOHO, 'zoho.disconnect': ZOHO, 'zoho.status': ZOHO,
  'zoho.syncNow': ZOHO,
};

/**
 * true: may reach a guest it is addressed to; false: never; about: only when it is about someone they
 * share a conversation with (and a person's record is cut down); cut: a cut-down version (hub.ts guestEvent).
 */
export type GuestEventRule = boolean | 'about' | 'cut';
export const GUEST_EVENTS: Record<EventName, GuestEventRule> = {
  'e2e.keysChanged': 'about', 'lounge.where': 'about', 'meeting.busy': 'about', presence: 'about', 'room.busy': 'about', 'user.added': 'about',
  'user.left': 'about', 'user.updated': 'about',
  'org.updated': 'cut', 'policy.updated': 'cut',
  'agenda.updated': true, 'ap.assigned': true, 'ap.updated': true, 'board.op': true, 'board.removed': true, 'board.updated': true,
  'cal.invited': true, 'cal.reminder': true, 'cal.removed': true, 'cal.updated': true, 'conv.removed': true, 'conv.updated': true, delivered: true,
  'emoji.updated': true, 'lounge.updated': true, 'me.devicePaired': true, 'meet.guestRefused': true, 'meet.joined': true, 'meet.knocked': true,
  'meet.knocks': true, 'meet.lobby': true, 'meet.minutesState': true, 'meet.occurrence': true, 'miniapp.state': true, 'msg.new': true,
  'msg.removed': true, 'msg.updated': true, 'note.removed': true, 'note.updated': true, 'point.data': true, 'point.invite': true,
  'point.session': true, read: true, 'relay.producer': true, 'relay.producerClosed': true, 'relay.reset': true, 'rec.removed': true, 'rec.updated': true, 'reminder.due': true, 'reminder.removed': true,
  'reminder.updated': true, 'room.breakoutNote': true, 'room.caption': true, 'room.chat': true, 'room.controlAsk': true, 'room.controlEnded': true,
  'room.controlRefused': true, 'room.data': true, 'room.ended': true, 'room.moved': true, 'room.muted': true, 'room.reaction': true,
  'room.removed': true, 'room.ring': true, 'room.signal': true, 'room.unmuteAsk': true, 'room.updated': true, 'room.write.declined': true,
  'sched.removed': true, 'sched.updated': true, 'star.updated': true, 'sticker.updated': true, typing: true, 'waiting.changed': true,
  'web.demoted': true, 'web.ended': true, 'web.promote': true, 'web.route': true, 'web.signal': true, 'web.streamStatus': true, 'web.update': true,
  'web.viewers': true,
  'admin.ai': false, 'ai.pc.order': false, 'ai.pc.ask': false, 'ai.pc.cancel': false, 'admin.backup': false, 'admin.cloudflare': false, 'admin.hubUpdate': false, 'admin.offboarded': false, 'admin.one': false,
  'admin.pending': false, 'admin.reports': false, 'admin.sheets': false, 'admin.zoho': false, 'botflow.catalog': false, 'botjob.changed': false,
  'botnet.pulse': false, 'cal.venues': false, 'dec.draft': false, 'dec.draftAnswered': false, 'dec.updated': false, 'device.updated': false,
  'flow.ran': false, 'flow.removed': false, 'flow.updated': false, 'group.desk.changed': false, 'group.join.answered': false, 'help.ask': false,
  'help.dropped': false, 'help.entry': false, 'help.session': false, 'help.staff': false, 'help.updated': false, 'lines.updated': false,
  'machine.frame': false, 'machine.list': false, 'machine.session': false, 'meet.followup': false, 'meet.suggestion': false,
  'meet.suggestionAnswered': false, 'miniapp.catalog': false, 'nib.changed': false, 'nib.me': false, 'nib.one.changed': false,
  'notices.changed': false, 'seating.updated': false, 'web.registered': false, 'widgets.updated': false, 'work.updated': false, 'zoho.status': false,
};

/** The rule for a request by name; one nobody has classified is refused. */
export function guestOp(op: unknown): { pass: true } | { refuse: string } | { answer: unknown } {
  const rule = typeof op === 'string' && Object.hasOwn(GUEST_OPS, op) ? GUEST_OPS[op as OpName] : false;
  if (rule === true) return { pass: true };
  if (rule === false) return { refuse: typeof op === 'string' && op.startsWith('admin.') ? ADMINS : REFUSED };
  return typeof rule === 'string' ? { refuse: rule } : rule;
}
export function guestEventRule(name: string): GuestEventRule {
  return Object.hasOwn(GUEST_EVENTS, name) ? GUEST_EVENTS[name as EventName] : false;
}

/**
 * Someone as a guest who shares a conversation with them sees them: name, job title, department, whether
 * they are free, away or out of office, and a guest's own badge and company. Not how to reach or find
 * them, their record in the Directory, their sign-in, what they wrote as their status, or who stands in for them.
 */
export function personForGuest(u: PublicUser): PublicUser {
  return {
    id: u.id,
    account: u.role === 'bot' ? u.account : '',
    displayName: u.displayName,
    role: u.role === 'owner' || u.role === 'admin' ? 'member' : u.role,
    title: u.title,
    statusText: null,
    availability: u.availability,
    createdAt: 0,
    profile: { departmentId: u.profile.departmentId, managerId: null, phone: null, extension: null, location: null, email: null, employeeId: null, joinedOn: null, birthday: null, fields: {} },
    availabilityUntil: u.availabilityUntil,
    lastSeen: u.lastSeen,
    readReceipts: u.readReceipts,
    ooo: u.ooo ? { until: u.ooo.until, message: null, delegateId: null } : null,
    guestKind: u.guestKind,
    company: u.company,
  };
}

/** The office's settings a guest's app works by; never its data rules, networks or remote-support settings. */
export function policyForGuest(p: OfficePolicy): OfficePolicy {
  const out: OfficePolicy = { editWindowMinutes: p.editWindowMinutes, maxUploadMb: p.maxUploadMb, peerFallback: p.peerFallback, allowRecording: p.allowRecording };
  if (p.cameraConsent !== undefined) out.cameraConsent = p.cameraConsent;
  if (p.requireE2E !== undefined) out.requireE2E = p.requireE2E;
  if (p.allowTranscription !== undefined) out.allowTranscription = p.allowTranscription;
  return out;
}

/** Names of the departments of the people a guest knows; not the office's structure, heads or profile fields. */
export function orgForGuest(org: OrgInfo, known: PublicUser[]): OrgInfo {
  const of = new Set(known.map((u) => u.profile.departmentId));
  return { departments: org.departments.filter((d) => of.has(d.id)).map((d) => ({ id: d.id, name: d.name, parentId: null, headId: null, createdAt: 0 })), fields: [] };
}
