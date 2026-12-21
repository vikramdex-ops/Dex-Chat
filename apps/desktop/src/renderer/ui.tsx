// Shared UI building blocks: icons, avatars, controls, toasts and formatting helpers.
// the base stylesheet comes first: every screen's own styles and drawing.css load after it and win
import './styles.css';
import './controls.css';
import './scrollbars.css';
import './tooltip.css';
import { Fragment, createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import type { PublicUser } from '@dex/core';
import { shownNotOpened, shownUnmarked } from '@dex/core/runnable';
import { installTooltips } from './tooltip.ts';

const PATHS = {
  home: 'M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6 9c.5-3.4 2.9-5.5 6-5.5s5.5 2.1 6 5.5M16 4.3a3.4 3.4 0 0 1 0 6.4M18 14.6c1.8.8 2.8 2.6 3 5.4',
  shield: 'M12 3.5 5 6v5.5c0 4.3 2.9 7.9 7 9 4.1-1.1 7-4.7 7-9V6zM9 12l2.2 2.2L15.5 10',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-1.6.1-1.4-.1-1.4 2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-2.4-1.4L14.2 2h-4.4l-.4 2.6A7.6 7.6 0 0 0 7 6L4.6 5 2.6 8.5l2 1.6-.1 1.4.1 1.4-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 2.4 1.4l.4 2.7h4.4l.4-2.6a7.6 7.6 0 0 0 2.4-1.4l2.4 1 2-3.4z',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm4.7-1.8L20 20',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  x: 'M6 6l12 12M18 6 6 18',
  monitor: 'M3.5 5h17v11h-17zM9 20h6M12 16v4',
  server: 'M4 4.5h16v6H4zM4 13.5h16v6H4zM7.5 7.5h.01M7.5 16.5h.01',
  lock: 'M6 10.5h12V20H6zM8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5',
  unlock: 'M6 10.5h12V20H6zM8.5 10.5V8a3.5 3.5 0 0 1 6.9-.8',
  refresh: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4v4.5H15',
  clock: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm0-12v4.5l3 2',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0-13v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4',
  moon: 'M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10Z',
  laptop: 'M5 6h14v9H5zM3 18h18',
  power: 'M12 3.5V11M7 6.5a7 7 0 1 0 10 0',
  tray: 'M4 14h4l1.5 2.5h5L16 14h4M4 14l2.5-8h11L20 14v5H4z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8.5c.6-3.8 3.4-6 7-6s6.4 2.2 7 6',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  info: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm0-9v5M12 8h.01',
  wifi: 'M2.5 9a14 14 0 0 1 19 0M5.5 12.3a9.5 9.5 0 0 1 13 0M8.6 15.5a5 5 0 0 1 6.8 0M12 19h.01',
  warning: 'M12 4 2.8 19.5h18.4zM12 10v4.5M12 17h.01',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  pulse: 'M3 12h4l2.5-6 4 12 2.5-6H21',
  plus: 'M12 5v14M5 12h14',
  back: 'M15 5l-7 7 7 7',
  paperclip: 'M20 11.5 12 19.5a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.7 17.2a1.7 1.7 0 0 1-2.4-2.4L15 7',
  doc: 'M6 3.5h8l4 4V20.5H6zM14 3.5v4h4M9 12h6M9 15.5h6',
  sheet: 'M4.5 4.5h15v15h-15zM4.5 9.5h15M4.5 14.5h15M10 4.5v15',
  drawing: 'M4 20 20 4M4 20V10M4 20h10M14 4h6v6M8 16l2 2',
  minus: 'M5 12h14',
  rotate: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v3.5H16',
  archive: 'M4 7.5h16v12H4zM3 4.5h18v3H3zM10 11.5h4',
  play: 'M7 5v14l11-7z',
  open: 'M14 4.5h5.5V10M19.5 4.5 11 13M17 13.5V19.5H4.5V7H10',
  download: 'M12 4.5v11M7 11l5 5 5-5M5 19.5h14',
  /** Voice: a Room on plan with sound leaving it (not a handset). */
  phone: 'M3.5 6.5h9v11h-9zM3.5 10h3.5v4H3.5M15.5 9.5a3.5 3.5 0 0 1 0 5M18.5 7a7 7 0 0 1 0 10',
  history: 'M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4.5v3h3M12 8v4.5l3 2',
  globe: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM3.5 12h17M12 3.5c2.3 2.3 3.5 5.2 3.5 8.5s-1.2 6.2-3.5 8.5c-2.3-2.3-3.5-5.2-3.5-8.5S9.7 5.8 12 3.5z',
  mobile: 'M8 3.5h8a1.5 1.5 0 0 1 1.5 1.5v14a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 19V5A1.5 1.5 0 0 1 8 3.5zM11 17.5h2',
  // a box with an arrow leaving it (Share, on an iPhone), and a box with a plus (Add to Home Screen)
  'share-out': 'M12 14.5V3.5M8.5 7 12 3.5 15.5 7M8 10H6.5A1.5 1.5 0 0 0 5 11.5v7A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5H16',
  'add-box': 'M6.5 4h11A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5v-11A2.5 2.5 0 0 1 6.5 4zM12 8.5v7M8.5 12h7',
  /** Leave or end: a door with the way out (not a hung-up handset). */
  'phone-off': 'M3.5 20.5h10M5.5 20.5V3.5h7v17M10 12h.01M13.5 12h7.5M18 9l3 3-3 3',
  video: 'M3.5 6.5h12v11h-12zM15.5 10.5l5-3v9l-5-3',
  'video-off': 'M3.5 6.5h12v11h-12zM15.5 10.5l5-3v9l-5-3M3 3l18 18',
  mic: 'M12 3.5a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0v-5a3 3 0 0 1 3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21',
  'mic-off': 'M12 3.5a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0v-5a3 3 0 0 1 3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M4 4l16 16',
  record: 'M12 19.5a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  screen: 'M3.5 4.5h17v12h-17zM8.5 20h7M12 16.5V20M12 8v5M9.5 10.5 12 8l2.5 2.5',
  minimize: 'M5 19h14M9 5v6H3M15 5v6h6',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  bell: 'M6 16.5h12l-1.5-2.5V10a4.5 4.5 0 0 0-9 0v4zM10 19.5h4',
  eye: 'M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  volume: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11',
  textsize: 'M3.5 18 8 6l4.5 12M5 14h6M14.5 18l3-8 3 8M15.5 15.5h4',
  rows: 'M4 6h16M4 10h16M4 14h16M4 18h16',
  mute: 'M6 16.5h10.5M10 19.5h4M7.5 10a4.5 4.5 0 0 1 7.7-3.2M16.5 10.5V14l1.5 2.5M4 4l16 16',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
  reply: 'M10 7 5 12l5 5M5 12h9a5 5 0 0 1 5 5v1',
  smile: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm-3.5-6.5c.8 1.4 2 2 3.5 2s2.7-.6 3.5-2M9 9.5h.01M15 9.5h.01',
  copy: 'M8 8h11v12H8zM5 16V4h11',
  trash: 'M5 7h14M10 7V4.5h4V7M7 7l1 13h8l1-13',
  at: 'M16 12a4 4 0 1 1-1.2-2.9M16 8v5.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.6 7.2',
  /** Send on: a transmittal, a sheet with a dimension arrow leaving it (not a paper plane). */
  send: 'M4 4.5h8l3 3v3M4 4.5v15h11v-3M8.5 13.5H20.5M17.5 10.5l3 3-3 3',
  /** Messages: a spine with entries hanging off it (not a speech bubble). */
  chat: 'M5 3.5v17M5 7h2.5M5 14h2.5M10.5 6h9M10.5 9h6M10.5 13h9M10.5 16h5',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  star: 'M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.6L12 16.7l-5.1 2.7 1-5.6-4.1-4 5.7-.8z',
  alarm: 'M12 20.5a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15Zm0-11v3.5l2.5 1.5M4 5.5 6.5 3M20 5.5 17.5 3',
  forward: 'M14 7l5 5-5 5M19 12h-9a5 5 0 0 0-5 5v1',
  poll: 'M5 19.5V11M10 19.5V5M15 19.5v-6M20 19.5V8',
  calendar: 'M4.5 6h15v14h-15zM4.5 10.5h15M8.5 3.5v4M15.5 3.5v4',
  desk: 'M3.5 9h17M5 9v10.5M19 9v10.5M5 14h6M8 4.5h8L18 9H6z',
  unread: 'M4.5 6.5h15v11h-15zM4.5 7l7.5 6 7.5-6',
  // three solid dots (small rings closed by the stroke): zero-length strokes drew them about a pixel wide
  more: 'M4.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M10.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0M16.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0',
  schedule: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm0-12v4.5l3 2M3.5 20.5l3-3',
  pause: 'M8.5 5.5v13M15.5 5.5v13',
  repeat: 'M5 10a6 6 0 0 1 10.5-4L18 8.5M18 4.5v4h-4M19 14a6 6 0 0 1-10.5 4L6 15.5M6 19.5v-4h4',
  /** Direct: two linked tiles. */
  direct: 'M5.5 5.5h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2zM15.5 11.5h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2zM10.5 9H17v2.5',
  /** Directory: an index card with a tab. */
  card: 'M3.5 7h17v12.5h-17zM5.5 7V4.5h5V7M6.5 10.5h4v4h-4zM13 11h5M13 14h4M6.5 17h11',
  /** Keep on my Desk: a desk drawer. */
  drawer: 'M4 4.5h16v15H4zM4 12h16M10 8.25h4M10 15.75h4',
  /** Send: a dimension arrow ending in an extension tick. */
  dimsend: 'M3.5 12H19M14.5 7.5 19 12l-4.5 4.5M20.5 5.5v13',
  chevron: 'M7 10l5 5 5-5',
  /** A rubber stamp (reactions). */
  stamp: 'M9.5 4h5v5l3 3.5h-11l3-3.5zM5 14.5h14v3H5zM6 20.5h12',
  /** A side-track: a branch off the spine. */
  branch: 'M7 3.5v9a4.5 4.5 0 0 0 4.5 4.5H20M16.5 13.5 20 17l-3.5 3.5',
  /** Close a Pane: a sheet folding away. */
  'pane-close': 'M4.5 4.5h15v15h-15zM9.5 9.5l5 5M14.5 9.5l-5 5',
  /** Lay a Pane beside the others. */
  beside: 'M3.5 5h7.5v14H3.5zM13 5h7.5v14H13zM16.75 9.5v5M14.5 12h4.5',
  /** Restyle: a line of text with a revision delta over it. */
  restyle: 'M4 17.5h9M4 13.5h6M15.5 4.5 20 12h-9zM15.5 15v5',
  /** A Decision: a question that branches into outcomes. */
  decision: 'M12 4l6 6-6 6-6-6zM6 10H3.5v9M18 10h2.5v9M12 16v3.5',
  /** A drag grip on the tool column. */
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  /** Reaction insights: bars on an axis. */
  insight: 'M4 4v16h16M8 16V11M12 16V7M16 16v-3',
  /** Nib: a drafting pen's nib, with its slit and breather hole. */
  nib: 'M8.5 3.5h7v3l2.5 4L12 20.5 6 10.5l2.5-4zM8.5 6.5h7M12 20.5v-7.6M12 12.9a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
  /** A day sheet: a ruled sheet with a tick. */
  daysheet: 'M5 3.5h14v17H5zM8 8h8M8 11.5h5M8 15l1.8 1.8L13.5 13',
  /** A reference: a sheet with a leader pointing elsewhere. */
  reference: 'M4.5 4.5h9v11h-9zM13.5 10H20M16.5 6.5 20 10l-3.5 3.5M7 8h4M7 11h4',
  /** An action point: a register's tick box with a leader to whoever acts on it. */
  action: 'M4 5h6v6H4zM5.4 8.1l1.3 1.3 2.1-2.5M12.5 8H20M4 15.5h10M17 12.5l3 3-3 3',
  /** A notice: a sheet held up by a drawing pin, with its lines. */
  notice: 'M5 6.5h14V20H5zM10.2 6.4a1.8 1.8 0 1 1 3.6 0M8 11h8M8 14h8M8 17h5',
  /** A letter for staff without the app: a sheet folded into its cover. */
  mail: 'M3.5 6h17v12h-17zM3.5 6.5l8.5 6.5 8.5-6.5',
  /** A meeting's recap: a sheet with its title block in the corner. */
  recap: 'M4 3.5h16v17H4zM11.5 14.5h8.5M11.5 14.5v6M15.5 14.5v6M7 7.5h10M7 10.5h6',
  /** Help from IT: a ring buoy (an outer and an inner ring held by four bands). */
  lifebuoy: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17Zm0-5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM6 6l3.5 3.5M14.5 14.5 18 18M18 6l-3.5 3.5M9.5 14.5 6 18',
  /** A bot: a square instrument tag with a stem and two read-outs (never a face). */
  bot: 'M5 7.5h14v11H5zM12 7.5V4M10 4h4M8.5 12h2M13.5 12h2M8.5 15.5h7',
  /** A shared screen only (no voice, no camera): a sheet on a stand with its rays. */
  screenshare: 'M3.5 4.5h17v12h-17zM8.5 20h7M12 16.5V20M8 12.5l2.5-3 2 2 3.5-4',
  /** On hold: two bars inside a frame. */
  hold: 'M4 4.5h16v15H4zM10 9v6M14 9v6',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

// Brand-harmonious avatar colours (all pass 4.5:1 with white initials).
const AVATAR_COLORS = ['#1e6066', '#1c7680', '#2f5d8a', '#6a4c93', '#8a3b5c', '#a0522d', '#4d6b2f', '#3d5a5e', '#7a5a14', '#305f72'];

export function colorFor(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return ((parts[0][0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export type Presence = 'on' | 'off' | 'away' | 'room' | 'dnd' | 'busy' | 'meeting';

// Presence of everyone, refreshed by the app frame whenever the session changes.
let presenceSource: { online: Set<string>; away: Set<string>; inRoom: Set<string>; inMeeting: Set<string>; users: Map<string, PublicUser> } = { online: new Set(), away: new Set(), inRoom: new Set(), inMeeting: new Set(), users: new Map() };
export function setPresenceSource(online: string[], away: string[], users: PublicUser[], inRoom: string[] = [], inMeeting: string[] = []): void {
  presenceSource = { online: new Set(online), away: new Set(away), inRoom: new Set(inRoom), inMeeting: new Set(inMeeting), users: new Map(users.map((u) => [u.id, u] as const)) };
}
export function presenceFor(id: string): Presence {
  const { online, away, users } = presenceSource;
  if (!online.has(id)) return 'off';
  if (presenceSource.inRoom.has(id)) return 'room';
  if (away.has(id)) return 'away';
  const a = users.get(id)?.availability;
  if (a === 'dnd') return 'dnd';
  if (presenceSource.inMeeting.has(id)) return 'meeting';
  return a === 'busy' ? 'busy' : 'on';
}

/** Some tiles are drawn rather than lettered (a bot a member made): bots/BotMark.tsx supplies them. */
type TileArt = (id: string, size?: 'sm' | 'lg') => { colour: string; node: ReactNode; monogram: boolean } | null;
let tileArt: TileArt = () => null;
export function setTileArt(f: TileArt): void { tileArt = f; }

/** The tile colour of a bot without a mark of its own (integrations, the system's account bot). */
const BOT_TILE = '#2f4b50';
/** Is this account a bot (office bots, integrations, Nib, member-made bots)? From the user given or the directory. */
export function isBot(user: Pick<PublicUser, 'id'> & { role?: PublicUser['role'] }): boolean {
  return (user.role ?? presenceSource.users.get(user.id)?.role) === 'bot';
}

/** Rounded-square tile with initials; presence is a beacon ring around it, never a dot. */
export function Avatar({ user, online, presence, size }: {
  user: Pick<PublicUser, 'id' | 'displayName'>;
  online?: boolean;
  presence?: Presence;
  size?: 'sm' | 'lg';
}) {
  const p: Presence | undefined = presence ?? (online === undefined ? undefined : online ? 'on' : 'off');
  const art = tileArt(user.id, size);
  // a bot is never drawn like a person: a square tile with its own mark (or the instrument tag every
  // office bot and integration carries), no beacon ring, and a bar under it like an instrument's tag
  const bot = art || isBot(user);
  if (bot) {
    return (
      <span className={`avatar bot-tile is-bot${art?.monogram ? ' mono' : ''}${art ? '' : ' generic'}${size ? ` ${size}` : ''}`} style={{ background: art?.colour ?? BOT_TILE }} translate="no" title={`${user.displayName} · bot`}>
        {art ? art.node : <Icon name="bot" size={size === 'lg' ? 30 : size === 'sm' ? 17 : 21} />}
      </span>
    );
  }
  return (
    <span className={`avatar${size ? ` ${size}` : ''}`} data-presence={p} style={{ background: colorFor(user.id) }} translate="no"
      title={p ? `${user.displayName} · ${presenceText(user.id, p)}` : user.displayName}>
      {initials(user.displayName)}
    </span>
  );
}

export const PRESENCE_LABEL: Record<Presence, string> = { on: 'at their desk', off: 'offline', away: 'away', room: 'in a Room', dnd: 'no interruptions', busy: 'heads-down', meeting: 'in a meeting' };

/** A finer word for someone in a Room ("in Piping desk" for a lounge), from whoever knows (lounges/store.ts). */
let presenceNote: (id: string) => string | null = () => null;
export function setPresenceNote(f: (id: string) => string | null): void { presenceNote = f; }
/** How someone's presence reads: "at their desk", "in Piping desk"… */
export function presenceText(id: string, p: Presence): string { return (p === 'room' && presenceNote(id)) || PRESENCE_LABEL[p]; }

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="toggle" onClick={() => onChange(!checked)} />;
}

/** A switch with its label beside it, for forms and dialogs (the whole row toggles). */
export function ToggleRow({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="toggle-row" onClick={(e) => { e.preventDefault(); onChange(!checked); }}>
      <Toggle checked={checked} onChange={() => {}} label={label} />
      <span>{label}</span>
    </label>
  );
}

/** A choice of one, drawn as a row of ruled cells (`className` adds a variant, such as the Control room's register). */
export function Segmented<T extends string | number>({ value, options, onChange, label, className }: {
  value: T; label: string; onChange: (v: T) => void; options: Array<{ value: T; label: string; icon?: IconName; badge?: number }>; className?: string;
}) {
  return (
    <div className={`seg${className ? ` ${className}` : ''}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.icon && <Icon name={o.icon} size={16} />}
          {o.label}
          {!!o.badge && <span className="badge">{o.badge}</span>}
        </button>
      ))}
    </div>
  );
}

export const ROLE_LABEL: Record<PublicUser['role'], string> = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest', bot: 'Integration' };

export function relativeTime(ts: number | null, now = Date.now()): string {
  if (!ts) return 'never';
  const s = Math.round((now - ts) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d} d ago`;
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Short, human-checkable code for a device so admins can confirm who they approve. */
export function deviceCode(deviceId: string): string {
  return deviceId.slice(0, 8).toUpperCase().replace(/(.{4})/, '$1 ');
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const visible = (el: HTMLElement) => !!(el.offsetParent || el.getClientRects().length);
/** The keyboard stays inside a dialog: Tab from the last control goes back to the first. */
export function trapTab(e: React.KeyboardEvent<HTMLElement>): void {
  if (e.key !== 'Tab') return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
  if (!all.length) { e.preventDefault(); return; }
  const first = all[0];
  const last = all[all.length - 1];
  if (e.shiftKey && (document.activeElement === first || !e.currentTarget.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}
/**
 * Focus for a dialog or sheet: into it when it opens (its first field, or the dialog itself),
 * and back to whatever had it when it closes.
 */
export function useDialogFocus(ref: React.RefObject<HTMLElement | null>, field = true): void {
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = ref.current;
    if (el && !el.contains(document.activeElement)) {
      const first = !field ? undefined : [...el.querySelectorAll<HTMLElement>('input:not([disabled]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea:not([disabled]), select:not([disabled])')].find(visible);
      (first ?? el).focus({ preventScroll: true });
    }
    return () => {
      const now = document.activeElement;
      if (before?.isConnected && (!now || now === document.body || el?.contains(now))) before.focus({ preventScroll: true });
    };
  }, [ref, field]);
}
/** Is this the dialog on top (the last one opened)? Escape closes only that one. */
const onTop = (el: HTMLElement | null) => { const all = document.querySelectorAll('.scrim'); return !!el && all[all.length - 1] === el; };

/** A centred dialog over a blurred scrim, rendered at the top of the document. */
export function Dialog({ title, children, onClose, narrow }: { title: string; children: ReactNode; onClose: () => void; narrow?: boolean }) {
  const scrim = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useDialogFocus(box);
  useEffect(() => {
    // The Escape is spent once a dialog closes: the dialog under it may see this keydown after the top one is
    // already gone (React commits between window listeners), and must not take itself for the top one and close too.
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && onTop(scrim.current)) { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return createPortal(
    <div ref={scrim} className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} tabIndex={-1} onKeyDown={trapTab} className={`dialog wide${narrow ? ' narrow' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div style={{ display: 'flex', width: '100%', alignItems: 'center' }}>
          <h2 style={{ flex: 1 }}>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={16} /></button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * A menu or picker anchored to a button, rendered at the top of the document so a
 * scrolling or clipped container never cuts it off. Flips above the anchor near the bottom.
 */
/** Arrow keys, Home and End move between the items of a menu (from its search field too). */
export function menuKeys(e: React.KeyboardEvent<HTMLElement>): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
  if (typing && (e.key === 'Home' || e.key === 'End')) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')].filter(visible);
  if (!items.length) return;
  e.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLElement);
  const down = e.key === 'ArrowDown';
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : at < 0 ? (down ? 0 : items.length - 1) : (at + (down ? 1 : -1) + items.length) % items.length;
  items[next].focus();
}

export function Popover({ anchor, onClose, className, children, align = 'end' }: {
  anchor: HTMLElement | null; onClose: () => void; className: string; children: ReactNode;
  /** 'right': beside the anchor, for menus that open from a vertical tool column. */
  align?: 'start' | 'end' | 'right';
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!anchor || !el) return;
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      let left = align === 'end' ? a.right - w : align === 'right' ? a.right + 6 : a.left;
      left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
      let top = align === 'right' ? a.top - 6 : a.bottom + 6;
      if (top + h > window.innerHeight - 8) top = Math.max(8, align === 'right' ? window.innerHeight - h - 8 : a.top - h - 6);
      setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
    };
    place();
    // content that arrives or opens later (a submenu, items loaded on open) places it again
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [anchor, align]);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current?.contains(e.target as Node) || anchor?.contains(e.target as Node)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    // opening it (and focusing a field in it) can nudge a scrolled panel: ignore that first moment
    const opened = Date.now();
    const scroll = (e: Event) => { if (Date.now() - opened > 300 && !ref.current?.contains(e.target as Node)) onClose(); };
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', onClose);
    };
  }, [anchor, onClose]);
  // a menu takes the keyboard when it opens (unless a field in it already has it) and gives it back when it closes
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !el.contains(document.activeElement)) el.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    return () => { if (el?.contains(document.activeElement) && anchor?.isConnected) anchor.focus({ preventScroll: true }); };
  }, [anchor]);
  return createPortal(
    <div ref={ref} className={`popover ${className}`} onKeyDown={menuKeys} style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0 }}>{children}</div>,
    document.body,
  );
}

// ------------------------------------------------------------------ toasts
/** A button in a toast, such as Undo. */
export interface ToastAction { label: string; run: () => void }
interface Toast { id: number; text: string; bad?: boolean; action?: ToastAction }
type Push = (text: string, bad?: boolean, action?: ToastAction) => void;
/** For a `.catch` on something the person clicked: the reason is shown, from anywhere in the app. */
export const sayProblem = (e: unknown): void => { window.dispatchEvent(new CustomEvent('dex-toast', { detail: e instanceof Error ? e.message : String(e) })); };
const ToastCtx = createContext<Push>(() => {});
export const useToast = () => useContext(ToastCtx);
/** Long enough to read: longer for long text, for problems and for toasts with a button. */
const toastTime = (t: Toast) => Math.max(t.action ? 7000 : 4200, 1800 + t.text.length * 55) + (t.bad ? 1800 : 0);

export function ToastHost({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  // everything below is drawn afresh on 'dex-redraw' (a new language), where the window cannot reload
  const [epoch, setEpoch] = useState(0);
  useEffect(() => {
    const on = () => setEpoch((n) => n + 1);
    window.addEventListener('dex-redraw', on);
    return () => window.removeEventListener('dex-redraw', on);
  }, []);
  // the app's own tooltip, in place of the system's, for every `title` in this window (tooltip.ts)
  useEffect(() => installTooltips(), []);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const drop = useCallback((id: number) => { clearTimeout(timers.current.get(id)); timers.current.delete(id); setToasts((t) => t.filter((x) => x.id !== id)); }, []);
  const later = useCallback((id: number, ms: number) => { clearTimeout(timers.current.get(id)); timers.current.set(id, setTimeout(() => drop(id), ms)); }, [drop]);
  const push = useCallback<Push>((text, bad, action) => {
    const t: Toast = { id: Date.now() + Math.random(), text, bad, action };
    setToasts((all) => [...all.slice(-3), t]);
    later(t.id, toastTime(t));
  }, [later]);
  // parts of the app without access to the toast context (message formatting) raise errors this way
  useEffect(() => {
    // a plain string is a problem; { text, ok: true } is good news (a reference posted from a drag)
    const on = (e: Event) => { const d = (e as CustomEvent).detail as unknown; if (d && typeof d === 'object' && 'text' in d) push(String((d as { text: unknown }).text), (d as { ok?: boolean }).ok !== true); else push(String(d), true); };
    window.addEventListener('dex-toast', on);
    return () => window.removeEventListener('dex-toast', on);
  }, [push]);
  // a program or script someone asked to open was shown in its folder instead: say why, wherever it was asked
  useEffect(() => window.dex?.onShownInFolder?.((name, why) => push(why === 'unmarked' ? shownUnmarked(name) : shownNotOpened(name))), [push]);
  return (
    <ToastCtx.Provider value={push}>
      <Fragment key={epoch}>{children}</Fragment>
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast${t.bad ? ' bad' : ''}`} role={t.bad ? 'alert' : undefined}
            onMouseEnter={() => clearTimeout(timers.current.get(t.id))} onMouseLeave={() => later(t.id, 2500)}>
            <Icon name={t.bad ? 'warning' : 'check'} />
            <span className="toast-text">{t.text}</span>
            {t.action && <button className="btn sm toast-action" onClick={() => { drop(t.id); t.action!.run(); }}>{t.action.label}</button>}
            <button className="icon-btn toast-x" aria-label="Dismiss" title="Dismiss" onClick={() => drop(t.id)}><Icon name="x" size={14} /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/**
 * A richer tooltip than `title` gives, spread onto the control: `<button aria-label="Search" {...tip('Search', { keys: 'Ctrl+K' })} />`.
 * `keys` is a shortcut shown as key caps, `more` a quieter second line, `side` where it prefers to sit.
 * The control still needs its own name (visible words or aria-label); the tooltip's words are its description.
 */
export function tip(text: string, o: { keys?: string; more?: string; side?: 'top' | 'bottom' | 'left' | 'right' } = {}): Record<string, string> {
  const description = [text, o.more].filter(Boolean).join('. ');
  return {
    'data-tip': text, 'aria-description': description,
    ...(o.keys ? { 'data-tip-keys': o.keys, 'aria-keyshortcuts': o.keys } : {}),
    ...(o.more ? { 'data-tip-more': o.more } : {}),
    ...(o.side ? { 'data-tip-side': o.side } : {}),
  };
}

// Asking before something that cannot be taken back lives in confirm.tsx (one dialog for the whole app).
export { confirmAction } from './confirm.tsx';
