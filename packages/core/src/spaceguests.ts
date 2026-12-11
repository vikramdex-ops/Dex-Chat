// Invite a guest from a Space (docs/SPACE-GUESTS.md): the choices a Space offers, and the invitation
// text its maker copies for a client. The hub checks the choices again (apps/hub/src/guests.ts).

/** How long a guest invited from a Space keeps access, in days; nothing longer from a Space. */
export const SPACE_GUEST_DAYS = [7, 30, 90] as const;
export const SPACE_GUEST_DEFAULT_DAYS = 30;
/** How long the code itself can be used (the guest's time starts when they use it). */
export const SPACE_INVITE_VALID_DAYS = 14;
export const GUEST_NAME_LIMIT = 80;

/** The public download that always gives the newest Windows installer. */
export const INSTALLER_URL = 'https://github.com/dexterity-admin/dexterity-connect/releases/latest/download/DexterityConnect-Setup.exe';

const day = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * The invitation a Space's maker sends a client: plain text, ready to paste into an email or a chat.
 * Guests join in their browser only, with the link (management ruling, 11 December 2026: guests are not
 * asked to download the app), so there is no invitation without a browser link.
 */
export function clientInvitation(o: {
  guestName: string; inviter: string; office: string;
  /** The browser link that opens the web app with the invite in it. */
  link: string;
  /** The Space they are invited to; or, for a one-to-one invite, `people`: who they will talk to. */
  space?: string | null; people?: string[];
  codeExpiresAt: number; days: number;
}): string {
  const first = o.guestName.trim().split(/\s+/)[0] || 'there';
  return [
    `Hello ${first},`,
    '',
    o.space
      ? `${o.inviter} has invited you to the "${o.space}" Space of ${o.office} on Dexterity Connect, where we share messages and meetings on the project.`
      : `${o.inviter} has invited you to Dexterity Connect at ${o.office}, to exchange messages and meet with ${(o.people ?? []).join(', ') || o.inviter}.`,
    '',
    `Open this link in your browser to join. There is nothing to install: ${o.link}`,
    '',
    `The link can be used once, until ${day(o.codeExpiresAt)}. Your access then lasts ${o.days} days from when you join.`,
    o.space ? 'You will see this Space and the people in it, and nothing else in the office.' : 'You will see only the people named above, and nothing else in the office.',
  ].join('\n');
}
