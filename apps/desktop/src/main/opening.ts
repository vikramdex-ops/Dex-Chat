// What happens to a file that came from a conversation once it is on this PC: the name it gets, the
// mark that it came from elsewhere, and opening it. A program, script, installer or shortcut is
// never started from here, whatever asked for it (chat, search, a link, the viewer): it is shown in its
// folder (packages/core/src/runnable.ts has the list). Every openPath on a received file goes through openReceived.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { holdsMacros, runsWhenOpened } from '@dex/core/runnable';
import { appLog } from './applog.ts';

const MAX_NAME = 150;

/**
 * The name a received file gets on disk: nothing Windows refuses or drops (a closing dot or space), no
 * colon (it would name a hidden stream), no characters that turn the name round (so an .exe cannot
 * look like a .pdf in its folder), and the ending kept when a long name is cut.
 */
export function receivedName(name: string): string {
  const clean = String(name || '').replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').replace(/^\.+/, '_');
  const ext = path.extname(clean);
  const cut = clean.length <= MAX_NAME ? clean : ext.length <= 20 ? `${clean.slice(0, MAX_NAME - ext.length)}${ext}` : clean.slice(0, MAX_NAME).replace(/[. ]+$/, '');
  return (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(cut) ? `_${cut}` : cut) || 'file';
}

const ZONE = '[ZoneTransfer]\r\nZoneId=3\r\n';

/**
 * Mark a received file the way browsers do (the Zone.Identifier stream), so Windows and Office know it
 * came from elsewhere. Says whether the file has the mark now: drives that cannot hold one (FAT, some
 * shares) answer false. Other systems have no such mark, so nothing is missing there.
 */
export async function markReceived(file: string, platform: NodeJS.Platform = process.platform, write: (p: string, data: string) => Promise<void> = fsp.writeFile): Promise<boolean> {
  if (platform !== 'win32') return true;
  const mark = `${file}:Zone.Identifier`;
  try {
    await write(mark, ZONE);
    return true;
  } catch (err) {
    // a read-only file refuses a second mark: the one it got when it first arrived is as good
    if (/^ZoneId=[34]\s*$/m.test(await fsp.readFile(mark, 'utf8').catch(() => ''))) return true;
    appLog.warn('main', NOT_MARKED, { kind: path.extname(file).slice(0, 12).toLowerCase(), code: (err as NodeJS.ErrnoException).code ?? 'unknown' });
    return false;
  }
}
const NOT_MARKED = 'a received file could not be marked as coming from elsewhere';

/**
 * The file's name on disk: the name asked for can be another name for it (Windows' short names, SETUP~1.APP for
 * setup.application). A drive that cannot say is asked for the folder's list; null when the name is not in it.
 */
async function nameOnDisk(file: string, deps: OpenDeps): Promise<string | null> {
  try { return path.basename(await (deps.realpath ?? fsp.realpath)(file)); } catch { /* some virtual drives */ }
  const names = await (deps.readdir ?? fsp.readdir)(path.dirname(file)).catch(() => [] as string[]);
  return names.find((n) => n.toLowerCase() === path.basename(file).toLowerCase()) ?? null;
}

export interface OpenShell { openPath(p: string): Promise<string>; showItemInFolder(p: string): void }
/** For tests. */
export interface OpenDeps { mark?: (file: string) => Promise<boolean>; realpath?: (p: string) => Promise<string>; readdir?: (p: string) => Promise<string[]> }
/** Opened; or shown in its folder: it would run, or it can hold macros and could not be marked as received. */
export type Opened = 'opened' | 'folder' | 'unmarked';

/**
 * Open a received file with the program the system uses for its type, or show it in its folder when
 * opening would run it. `name` is what the conversation called it; the name on disk counts as well.
 * `error` is the system's answer when nothing opens it.
 */
export async function openReceived(file: string, name: string, shell: OpenShell, deps: OpenDeps = {}): Promise<{ how: Opened; error?: string }> {
  const marked = await (deps.mark ?? markReceived)(file);
  const real = await nameOnDisk(file, deps);
  const names = [name, path.basename(file), real ?? ''];
  if (real === null || names.some(runsWhenOpened)) { shell.showItemInFolder(file); return { how: 'folder' }; }
  if (!marked && names.some(holdsMacros)) { shell.showItemInFolder(file); return { how: 'unmarked' }; }
  const error = await shell.openPath(file);
  if (error) shell.showItemInFolder(file);
  return { how: 'opened', error: error || undefined };
}
