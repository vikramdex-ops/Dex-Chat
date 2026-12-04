// "Share to Dexterity Connect": other office tools open
// dexconnect://share?text=…&file=…&to=…&from=…&title=…&link=… and the desktop app shows what
// will be sent (apps/desktop/src/renderer/views/ShareDialog.tsx). Read here so it can be tested.
import { safeWorkbookLink } from './sheets.ts';

export interface ShareRequest {
  text: string;
  files: string[];
  /** Preselect: a Windows account ("DOMAIN\\name" or "name") or "space:Name". */
  to: string | null;
  /** Which tool asked, shown to the person. */
  from: string | null;
  /** Files and folders sent from Explorer (Send to ▸ Dexterity Connect): each is attached or sent as a path. */
  paths: string[];
}

/** Explorer's Send to: at most this many items in one message; more, and the folder's path is sent instead. */
export const SEND_TO_LIMIT = 25;

/**
 * The files and folders Explorer's Send to passed (the shortcut runs the app with `--share`, and
 * Explorer adds each selected item as an argument of its own), or null when the app was not started
 * that way. Chromium may move switches to the front, so paths are taken from anywhere on the line;
 * `skip` leaves out the app's own executable (and, in development, its folder).
 */
export function sendToPaths(argv: string[], skip: string[] = []): string[] | null {
  if (!argv.includes('--share')) return null;
  const not = new Set(skip.map((s) => s.toLowerCase()));
  return argv.filter((a) => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(a) && !not.has(a.toLowerCase()));
}

/** The share link for what Explorer sent. */
export function sendToLink(paths: string[]): string {
  const q = new URLSearchParams({ from: 'Explorer' });
  for (const p of paths) q.append('path', p);
  return `dexconnect://share?${q.toString()}`;
}

/** A path as a line of a message: quoted when it has a space, so every reader's app reads all of it. */
export const pathLine = (p: string): string => (/\s/.test(p) ? `"${p}"` : p);

/** The folder an Explorer selection came from (all items of one Send to share it). */
export function parentFolder(p: string): string {
  const up = p.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '');
  return /^[A-Za-z]:$/.test(up) ? `${up}\\` : up || p;
}

/** Words that are safe inside a Markdown link label. */
const linkLabel = (s: string): string => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

/**
 * The link a tool sent, ready to sit in a message. A workbook link keeps its `?at=<Sheet>!<Cell>`
 * whole (spaces and quotes in a sheet name are encoded, so the link does not end early); other
 * links have spaces encoded.
 */
function shareLink(link: string): string {
  const s = link.trim();
  return safeWorkbookLink(s) ?? s.replace(/\s/g, '%20');
}

/** Links the apps draw as a labelled Markdown link (apps/desktop/src/renderer/chat/format.tsx). */
const MARKDOWN_LINK = /^(?:https?|dexconnect|projectopener|dexterity|sleuth|datum):\/\/\S+$/i;

/** Read a dexconnect://share link. Returns null for anything else. */
export function parseShare(url: string): ShareRequest | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'dexconnect:' || !/^\/*share\/?$/.test(`${u.hostname}${u.pathname}`)) return null;
  const p = u.searchParams;
  const link = p.get('link')?.trim() ? shareLink(p.get('link')!) : '';
  const title = linkLabel(p.get('title') ?? '');
  // a titled link is written as a Markdown link (the title shows, the link opens); the card under
  // the message shows the rest (a workbook's sheet and cell)
  const linked = link ? (title && MARKDOWN_LINK.test(link) ? `[${title}](${link.replace(/\)/g, '%29')})` : `${title ? `${title}: ` : ''}${link}`) : '';
  const parts = [p.get('text') ?? '', linked].filter(Boolean);
  return {
    text: parts.join('\n').slice(0, 8000),
    files: p.getAll('file').filter((f) => f.trim()).slice(0, 20),
    to: p.get('to'),
    from: p.get('from')?.slice(0, 40) ?? null,
    paths: p.getAll('path').map((x) => x.trim()).filter(Boolean).slice(0, 1000),
  };
}
