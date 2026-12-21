// How the web app speaks of the device it runs on. The same app serves an iPhone's Home Screen and any
// browser a guest opens an invite link in, so nothing here says iPhone to someone on a computer.
import type { WebPushState } from '../shared/bridge.ts';

export type DeviceWord = 'iPhone' | 'iPad' | 'computer' | 'phone' | 'tablet';
/** `device` is the bridge's (it tells an iPhone and an iPad apart); `ua` the browser's own description, for the rest. */
export function deviceWord(device: 'iphone' | 'ipad' | 'other' | undefined, ua: string): DeviceWord {
  if (device === 'iphone') return 'iPhone';
  if (device === 'ipad') return 'iPad';
  return /Android/.test(ua) ? (/Mobile/.test(ua) ? 'phone' : 'tablet') : 'computer';
}
const apple = (w: DeviceWord): w is 'iPhone' | 'iPad' => w === 'iPhone' || w === 'iPad';

/** Preferences: what each state of the notifications means here. */
export function pushLines(w: DeviceWord): Record<WebPushState, string> {
  const off = 'Off. Messages reach you while the app is open.';
  if (apple(w)) {
    return {
      unsupported: `This browser cannot show notifications from web apps. On an ${w} they need ${w === 'iPad' ? 'iPadOS' : 'iOS'} 16.4 or later (Settings ▸ General ▸ Software Update).`,
      'not-installed': `Add Dexterity Connect to your Home Screen first: an ${w} shows notifications only for apps there.`,
      off,
      denied: `Blocked for Dexterity Connect. Turn them on in the ${w}'s Settings ▸ Notifications ▸ Dexterity.`,
      on: `On. Your office sends them through Apple's push service, encrypted so only this ${w} can read them.`,
    };
  }
  return {
    unsupported: 'This browser cannot show notifications from web pages. Messages reach you while the page is open.',
    'not-installed': 'This browser cannot show notifications for this page. Messages reach you while the page is open.',
    off: 'Off. Messages reach you while the page is open.',
    denied: 'Blocked for this site. Allow notifications for it in your browser\'s site settings, then open the page again.',
    on: `On. Your office sends them through your browser's push service, encrypted so only this ${w} can read them.`,
  };
}

/** Preferences: the section's heading and the lines beside the notifications. */
export function pushWords(w: DeviceWord): { heading: string; test: string; differs: string; how: string } {
  const sealed = 'Messages to an end-to-end encrypted conversation say only "New encrypted message" until you open the app.';
  return apple(w)
    ? {
      heading: `On this ${w}`, test: `Your office sends one to this ${w} now.`, differs: `What works differently on ${w}`,
      how: `Calls ring only while the app is open: ${w} does not let web apps ring in the background. ${sealed} Screen sharing needs the desktop app.`,
    }
    : {
      heading: 'In this browser', test: `Your office sends one to this ${w} now.`, differs: 'What works differently in a browser',
      how: `Calls ring only while the page is open. ${sealed}`,
    };
}
