// What a message is, in words: the body of its notification, the line in "While you were away" and
// the tray's summary. Every kind of message has words, so a notification is never blank (a file,
// a voice note or a Nib card has no text of its own). Pure: no window, no DOM, so it is unit-tested.
import type { FileInfo, Message, NibCardKind } from '@dex/core';

/** Every kind a message can be, as this module tells them apart (tests enumerate it). */
export const MESSAGE_KINDS = [
  'deleted', 'locked', 'system', 'meeting', 'poll', 'form', 'decision', 'botflow', 'miniapp', 'nib',
  'ref', 'voice', 'video', 'image', 'images', 'file', 'files', 'sticker', 'action', 'text', 'empty',
] as const;
export type MessageKind = typeof MESSAGE_KINDS[number];

/** The words used when nothing else can be said: never an empty notification. */
export const FALLBACK_BODY = 'Sent a message';

export interface SummaryContext {
  /** Plain text of a message body (mentions as names, markup dropped): chat/format.tsx plainPreview. */
  preview: (body: string) => string;
  /** A person's display name. */
  nameOf: (userId: string) => string;
}

export interface MessageSummary {
  kind: MessageKind;
  /** The notification body: one or two lines, never empty. */
  body: string;
  /** A short phrase for lists, lower case first: "shared Local Element Forces.xlsx". Never empty. */
  short: string;
  /** A single picture: the notification may show it (when message text may be shown). */
  imageId?: string;
}

/** Sizes as the app writes them everywhere: 56 KB, 1.2 MB. */
export function formatSize(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
  return `${n} B`;
}

const TYPE_LABELS: Record<string, string> = {
  xlsx: 'Excel workbook', xlsm: 'Excel workbook', xls: 'Excel workbook', xlsb: 'Excel workbook', csv: 'CSV file', ods: 'Spreadsheet',
  docx: 'Word document', doc: 'Word document', rtf: 'Document', odt: 'Document', txt: 'Text file', md: 'Text file',
  pptx: 'PowerPoint presentation', ppt: 'PowerPoint presentation',
  pdf: 'PDF document',
  dwg: 'AutoCAD drawing', dxf: 'DXF drawing', dgn: 'MicroStation drawing',
  nwd: 'Navisworks model', nwf: 'Navisworks model', nwc: 'Navisworks cache',
  zip: 'ZIP archive', '7z': '7-Zip archive', rar: 'RAR archive',
  png: 'Picture', jpg: 'Picture', jpeg: 'Picture', gif: 'Picture', webp: 'Picture', bmp: 'Picture',
  mp4: 'Video', webm: 'Video', mov: 'Video', mp3: 'Audio', m4a: 'Audio', wav: 'Audio',
  msg: 'Outlook message', eml: 'Email message',
};

/** "Excel workbook", "PDF document"; an unknown type by its extension ("I01 file"), or "File". */
export function fileTypeLabel(f: Pick<FileInfo, 'name' | 'mime'>): string {
  const dot = f.name.lastIndexOf('.');
  const ext = dot > 0 ? f.name.slice(dot + 1).toLowerCase() : '';
  if (ext && TYPE_LABELS[ext]) return TYPE_LABELS[ext];
  if (f.mime.startsWith('image/')) return 'Picture';
  if (f.mime.startsWith('video/')) return 'Video';
  if (f.mime.startsWith('audio/')) return 'Audio';
  return ext && ext.length <= 6 ? `${ext.toUpperCase()} file` : 'File';
}

const isPicture = (f: Pick<FileInfo, 'mime'>) => /^image\/(png|jpeg|gif|webp|bmp)$/.test(f.mime);

/** The recorders name their files "Voice note 12s.webm", "Video message 1m05s.webm", "Screen recording 2m00s.webm". */
const RECORDING_RE = /^(Voice note|Video message|Screen recording) (?:(\d+)m(\d{2})s|(\d+)s)\.(webm|m4a|mp4)$/;
function recording(f: Pick<FileInfo, 'name' | 'mime'>): { what: 'Voice note' | 'Video message' | 'Screen recording'; length: string } | null {
  const m = RECORDING_RE.exec(f.name);
  if (!m || !/^(audio|video)\//.test(f.mime)) return null;
  const secs = m[4] !== undefined ? Number(m[4]) : Number(m[2]) * 60 + Number(m[3]);
  return { what: m[1] as 'Voice note', length: `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` };
}

const fileLine = (f: FileInfo) => `${f.name} · ${fileTypeLabel(f)} · ${formatSize(f.size)}`;
function namesOf(files: FileInfo[]): string {
  const names = files.slice(0, 2).map((f) => f.name);
  return files.length > 2 ? `${names.join(', ')} and ${files.length - 2} more` : names.join(' and ');
}

/** Nib's cards, in a few words (a card's own text comes first; these are for a card without any). */
export const NIB_CARD_WORDS: Record<NibCardKind, string> = {
  lead: 'Day sheets from your team', register: 'The day sheet register', followup: 'Day sheets to follow up',
  week: 'The week in day sheets', ask: 'Your day sheet is still open', leave: 'A leave notice', cover: 'You are covering for a colleague',
  welcome: 'Hello from Nib', joiner: 'Welcome from Nib', hello: 'Hello from Nib', reply: 'A reply from Nib', leaveSpace: 'A leave notice',
  holidays: 'The office holidays', holidaysDone: 'The office holidays are set', knock: 'Someone is waiting to join a meeting',
  firstweek: 'Your first week', waiting: 'Waiting on an answer',
};

/** STICKER_RE in @dex/core protocol.ts (kept here so this module loads without the workspace packages). */
const STICKER = /^\[\[sticker:([0-9A-Za-z]{10,40})\]\]$/;

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Which kind a message is (the first that applies, in MESSAGE_KINDS order). */
export function messageKind(m: Message): MessageKind {
  if (m.deleted || m.removed) return 'deleted';
  if (m.e2e === 'locked') return 'locked';
  if (m.system) return 'system';
  if (m.meetCard) return 'meeting';
  if (m.poll) return 'poll';
  if (m.form) return 'form';
  if (m.decision) return 'decision';
  if (m.botflow) return 'botflow';
  if (m.miniapp) return 'miniapp';
  if (m.nib) return 'nib';
  if (m.ref) return 'ref';
  const files = m.files ?? [];
  if (files.length === 1) {
    const r = recording(files[0]);
    if (r) return r.what === 'Voice note' ? 'voice' : 'video';
  }
  if (files.length && files.every(isPicture)) return files.length === 1 ? 'image' : 'images';
  if (files.length) return files.length === 1 ? 'file' : 'files';
  if (m.actionPoint && !m.body.trim()) return 'action';
  if (STICKER.test(m.body)) return 'sticker';
  if (m.body.trim()) return 'text';
  return 'empty';
}

/** The words for a message. */
export function summarize(m: Message, ctx: SummaryContext): MessageSummary {
  const kind = messageKind(m);
  const text = m.body && kind !== 'locked' ? ctx.preview(m.body).trim() : '';
  const files = m.files ?? [];
  const names = (ids: string[]) => ids.map(ctx.nameOf).join(', ') || 'Someone';
  let body = '';
  let short = '';
  let imageId: string | undefined;
  switch (kind) {
    case 'deleted': body = 'Deleted a message'; break;
    case 'locked': body = 'Sent an encrypted message: open Dexterity Connect to read it'; short = 'sent an encrypted message'; break;
    case 'system': {
      const s = m.system!;
      body = s.kind === 'joined' ? `${names(s.users)} joined`
        : s.kind === 'left' ? `${names(s.users)} left`
          : s.kind === 'added' ? `Added ${names(s.users)}`
            : s.kind === 'removed' ? (s.why ? `${s.name ?? names(s.users)}’s guest access ended` : `Removed ${names(s.users)}`)
              : s.kind === 'renamed' ? `Renamed it to ${s.name ?? 'a new name'}`
                : `${names(s.users)} is away`;
      break;
    }
    case 'meeting': {
      const c = m.meetCard!;
      body = c.kind === 'started' ? `Meeting started: ${c.title}` : c.kind === 'recap' ? `Meeting notes: ${c.title}` : `Meeting cancelled: ${c.title}`;
      break;
    }
    case 'poll': body = `Poll: ${m.poll!.question}`; short = `started a poll: ${clip(m.poll!.question, 60)}`; break;
    case 'form': body = `Form: ${m.form!.title}`; short = `sent a form: ${clip(m.form!.title, 60)}`; break;
    case 'decision': body = `Decision: ${m.decision!.question}`; short = `asked for a decision: ${clip(m.decision!.question, 60)}`; break;
    case 'botflow': body = text || m.botflow!.title || 'Sent a card'; break;
    case 'miniapp': body = `Added ${m.miniapp!.name || 'a tool'}`; break;
    case 'nib': body = text || NIB_CARD_WORDS[m.nib!.kind] || 'A note from Nib'; break;
    case 'ref': {
      const r = m.ref!;
      if (r.kind === 'file' && r.file) body = `Shared a file: ${fileLine(r.file)}`;
      else if (r.kind === 'file') body = 'Shared a file';
      else {
        const said = r.message && r.access ? ctx.preview(r.message.body).trim() : '';
        body = `Shared a message from ${ctx.nameOf(r.authorId)}${said ? `: ${clip(said, 160)}` : ''}`;
      }
      if (text) body = `${text}\n${body}`;
      break;
    }
    case 'voice': case 'video': {
      const r = recording(files[0])!;
      body = `${r.what} · ${r.length}`;
      short = `sent a ${lower(r.what)} (${r.length})`;
      if (text) body = `${text}\n${body}`;
      break;
    }
    case 'image':
      body = `Sent a picture: ${files[0].name}`;
      short = 'sent a picture';
      imageId = files[0].id;
      if (text) body = `${text}\n${body}`;
      break;
    case 'images':
      body = `Sent ${files.length} pictures`;
      short = body.toLowerCase();
      if (text) body = `${text}\n${body}`;
      break;
    case 'file':
      body = text ? `${text}\nAttached: ${fileLine(files[0])}` : `Shared a file: ${fileLine(files[0])}`;
      short = `shared ${files[0].name}`;
      break;
    case 'files': {
      const total = formatSize(files.reduce((n, f) => n + (f.size || 0), 0));
      body = text ? `${text}\nAttached ${files.length} files: ${namesOf(files)} · ${total}` : `Shared ${files.length} files: ${namesOf(files)} · ${total}`;
      short = `shared ${files.length} files`;
      break;
    }
    case 'action': body = `Action point AP-${String(m.actionPoint!.n).padStart(2, '0')}${m.actionPoint!.text ? `: ${m.actionPoint!.text}` : ''}`; break;
    case 'sticker': body = 'Sent a sticker'; break;
    case 'text': body = text; break;
    case 'empty': body = ''; break;
  }
  if (m.forwardedFrom && kind === 'text') body = `Forwarded: ${body}`;
  body = body.trim() || FALLBACK_BODY;
  if (!short) short = kind === 'text' ? `“${clip(body.split('\n')[0], 80)}”` : lower(clip(body.split('\n')[0], 80));
  return imageId ? { kind, body, short, imageId } : { kind, body, short };
}

/** Where a message was, for its notification's title. */
export interface TitleParts {
  who: string;
  /** The Space's name, or '' for a Direct conversation. */
  where: string;
  /** A small group (a Direct with three or more people). */
  group?: boolean;
  mentioned?: boolean;
  sideTrack?: boolean;
  /** New messages in this conversation since it was last read, this one included. */
  count?: number;
}

/** "parthiban.M in Piping FST Iso Extraction", "parthiban.M mentioned you in …", "parthiban.M · 3 new". */
export function notifyTitle(t: TitleParts): string {
  const place = t.where || (t.group ? 'a group' : '');
  const base = t.mentioned ? `${t.who} mentioned you${place ? ` in ${place}` : ''}`
    : t.sideTrack ? `${t.who} replied in a side-track${place ? ` in ${place}` : ''}`
      : place ? `${t.who} in ${place}` : t.who;
  return t.count && t.count > 1 ? `${base} · ${t.count} new` : base;
}
