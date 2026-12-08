// Links from messages and cards in the iPhone web app. No other browser API than the two passed in,
// so the rules can be tested in Node.

/** The office's Windows tools (their link schemes), which have no iPhone app. */
const PC_TOOLS: Record<string, string> = { projectopener: 'Project Opener', dexterity: 'Dexterity Sheets', sleuth: 'Sleuth', datum: 'Datum' };

/**
 * Our own links go to the app's router; the web, mail and phone numbers open in a new browser
 * context (Safari, Mail, the phone); an office tool's link says it opens on the PC.
 */
export async function openLink(url: string, open: (url: string) => void = (u) => { window.open(u, '_blank', 'noopener'); }, events: EventTarget = window): Promise<void> {
  if (/^dexconnect:\/\//i.test(url)) { events.dispatchEvent(new CustomEvent('dex-deeplink', { detail: url })); return; }
  const scheme = url.match(/^([a-z][\w+.-]*):/i)?.[1]?.toLowerCase() ?? '';
  if (PC_TOOLS[scheme]) throw new Error(`${PC_TOOLS[scheme]} links open on your PC.`);
  if (!['http', 'https', 'mailto', 'tel'].includes(scheme)) throw new Error('This link cannot open here.');
  open(url);
}
