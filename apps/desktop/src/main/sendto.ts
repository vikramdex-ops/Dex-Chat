// Explorer ▸ Send to ▸ Dexterity Connect (docs/SEND-TO.md). A shortcut in this person's SendTo folder
// runs the app with `--share`; Explorer adds each selected file or folder as an argument, and the app
// turns them into a dexconnect://share link (packages/core/src/share.ts). The shortcut is kept while
// Preferences ▸ Start-up and windows ▸ "Send to" in Explorer is on, and removed when it is off; the
// uninstaller removes it from every profile (build/installer.nsh).
import path from 'node:path';
import fs from 'node:fs';
import { app, shell } from 'electron';
import { appLog } from './applog.ts';

const NAME = 'Dexterity Connect.lnk';
export const sendToShortcut = (): string => path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'SendTo', NAME);

/** Make (or mend) the shortcut when on, remove it when off. Windows and installed builds only. */
export function applySendTo(on: boolean, appId: string): void {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const lnk = sendToShortcut();
  try {
    if (!on) { if (fs.existsSync(lnk)) fs.unlinkSync(lnk); return; }
    const want = { target: process.execPath, args: '--share', icon: process.execPath, iconIndex: 0, description: 'Send to Dexterity Connect', appUserModelId: appId };
    if (fs.existsSync(lnk)) {
      const have = shell.readShortcutLink(lnk);
      if (have.target.toLowerCase() === want.target.toLowerCase() && have.args === want.args) return;
    } else fs.mkdirSync(path.dirname(lnk), { recursive: true });
    if (!shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', want)) appLog.warn('main', 'the Send to shortcut could not be written');
  } catch (e) {
    appLog.warn('main', 'the Send to shortcut could not be updated', { error: (e as Error).message });
  }
}
