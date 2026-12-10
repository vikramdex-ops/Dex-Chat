// One place that decides whether to show a system notification and play a sound, from the
// person's Preferences (Notifications section).
import { SETTINGS_EXTRA_DEFAULTS, type Settings } from '../shared/bridge.ts';
import { tr } from './i18n/index.ts';
import { playSound } from './sounds.ts';

type AlertPrefs = Pick<Settings, 'sound' | 'notifyFor' | 'showPreviews' | 'quietFrom' | 'quietTo' | 'remindAfter' | 'awayList'>;
let prefs: AlertPrefs = { ...SETTINGS_EXTRA_DEFAULTS };
/** Android plays the notification's own sound. */
let nativeSound = false;

export function setAlertPrefs(s: Partial<Settings>, platform?: string): void {
  nativeSound = platform === 'android';
  prefs = {
    sound: s.sound ?? prefs.sound, notifyFor: s.notifyFor ?? prefs.notifyFor, showPreviews: s.showPreviews ?? prefs.showPreviews, quietFrom: s.quietFrom ?? null, quietTo: s.quietTo ?? null,
    remindAfter: s.remindAfter ?? prefs.remindAfter, awayList: s.awayList ?? prefs.awayList,
  };
  prefsWatcher?.();
}
let prefsWatcher: (() => void) | null = null;
/** Told when the choices change (attention.tsx redraws the tray's words). */
export function watchAlertPrefs(f: () => void): void { prefsWatcher = f; }
/** The person's notification choices as they stand (attention.tsx reads them). */
export const alertPrefs = (): Readonly<AlertPrefs> => prefs;

/**
 * kind 'message': an ordinary message; 'personal': a Direct message, a mention or a reply to
 * you; 'reminder': reminders, meetings and invitations, which always notify.
 */
/** Now inside the person's quiet hours (which may run past midnight)? */
export function inQuietHours(now = new Date()): boolean {
  if (!prefs.quietFrom || !prefs.quietTo) return false;
  const m = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const t = now.getHours() * 60 + now.getMinutes();
  const a = m(prefs.quietFrom), b = m(prefs.quietTo);
  return a <= b ? t >= a && t < b : t >= a || t < b;
}

/** True in a popped-out conversation window: the main window notifies. */
export const isPopout = typeof location !== 'undefined' && location.hash.startsWith('#popout=');

/** A message's notification can be answered in place (Windows), unless the person hides message text. */
export interface AlertMessage { convId: string; messageId: string; parentId: string | null; imageId?: string }

/**
 * `privateBody`: what to say instead of the body when message text is hidden (default "New
 * message"); `tag`: a name to take the notification back by (notifyClear), for one that belongs to
 * no conversation. Returns whether a notification was shown.
 */
export function alertUser(kind: 'message' | 'personal' | 'reminder', title: string, body: string, link?: string, msg?: AlertMessage, opts?: { privateBody?: string; tag?: string }): boolean {
  if (isPopout) return false;
  if (kind !== 'reminder') {
    if (prefs.notifyFor === 'none' || inQuietHours()) return false;
    if (prefs.notifyFor === 'mentions' && kind === 'message') return false;
  }
  // a picture is shown only where message text may be
  const m = msg && kind !== 'reminder'
    ? { convId: msg.convId, messageId: msg.messageId, parentId: msg.parentId, reply: prefs.showPreviews, ...(prefs.showPreviews && msg.imageId ? { imageId: msg.imageId } : {}) }
    : undefined;
  // a reminder's title is the app's own words (translated); a message's title is a name or conversation, kept as written
  window.dex.notify(kind === 'reminder' ? tr(title) : title, prefs.showPreviews || kind === 'reminder' ? body : opts?.privateBody ?? tr('New message'), link, m, opts?.tag);
  if (!nativeSound) playSound(prefs.sound);
  return true;
}
