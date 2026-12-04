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

/** The invitation a Space's maker sends a client: plain text, ready to paste into an email or a chat. */
export function clientInvitation(o: {
  guestName: string; inviter: string; office: string; space: string; code: string;
  codeExpiresAt: number; days: number;
  /** When the hub also gives a way in from outside the office: a code that carries it, and a browser link. */
  outside?: { code: string; link: string } | null;
}): string {
  const first = o.guestName.trim().split(/\s+/)[0] || 'there';
  const steps = o.outside
    ? [
      `Open this link in a browser to join without installing anything: ${o.outside.link}`,
      `Or install Dexterity Connect for Windows (${INSTALLER_URL}), choose "I'm a guest with an invite code" and paste this code: ${o.outside.code}`,
    ]
    : [
      `Install Dexterity Connect for Windows: ${INSTALLER_URL}`,
      `Open it, choose "I'm a guest with an invite code" and paste this code: ${o.code}`,
    ];
  return [
    `Hello ${first},`,
    '',
    `${o.inviter} has invited you to the "${o.space}" Space of ${o.office} on Dexterity Connect, where we share messages and meetings on the project.`,
    '',
    ...steps.map((s, i) => `${i + 1}. ${s}`),
    '',
    `The code can be used once, until ${day(o.codeExpiresAt)}. Your access then lasts ${o.days} days.`,
    'You will see this Space and the people in it.',
  ].join('\n');
}
