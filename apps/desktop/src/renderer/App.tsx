// App frame in the "Drafting Table" design language (docs/DESIGN-LANGUAGE.md):
// title bar with brand, the Lens bar (ending in the GO TO field) and your own tile; content below;
// Preferences and the Control room slide in as sheets from the right. Phones get a bottom lens strip.
import { requestAdminTab } from './views/admin-tab.ts';
import { setAlertPrefs } from './alerts.ts';
import { AwayList, startAttention, stopAttention } from './attention.tsx';
import { Pane } from './chat/Pane.tsx';
import { formatTime, setTimeFormat } from './time.ts';
import { startPolicy } from './policy.ts';
import { startEmoji } from './emoji.tsx';
import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PublicUser, Session } from '@dex/core';
import type { AppState, MessageSound } from '../shared/bridge.ts';
import { isPhonePlatform } from '../shared/bridge.ts';
import { followFocus, type Held } from '../shared/winfocus.ts';
import logo from './app-icon.svg';
import { Avatar, Dialog, Icon, ToastHost, menuKeys, presenceFor, setPresenceSource, trapTab, useDialogFocus, useToast } from './ui.tsx';
import type { Availability } from '@dex/core';
import type { IconName } from './ui.tsx';
import { RequiredUpdate, UpdatePill, WhatsNew } from './UpdateUi.tsx';
import { BatteryPrompt } from './views/NotifyCheck.tsx';
import { WebPushPrompt } from './views/WebApp.tsx';
import { CommandPalette } from './CommandPalette.tsx';
import { Onboarding } from './views/Onboarding.tsx';
import { useConnNotice } from './conn-notice.ts';
import { Home } from './views/Home.tsx';
import { People } from './views/People.tsx';
import { SettingsView } from './views/Settings.tsx';
import { ChatView } from './chat/ChatView.tsx';
import { addConversation, chatState, loadDrafts, markReadUpTo, replyFromNotification, startChat, stopChat, useChat } from './chat/store.ts';
import { convTitle } from './chat/Switchboard.tsx';
import { kindIcon, kindLabel } from './chat/spaceKind.ts';
import type { Chip } from './chat/Switchboard.tsx';
import { closePane, focusPane, openInPane, panesNow } from './chat/panes.ts';
import { CLOSE, LUNCH, endOfToday, hm, todayAt } from './chat/officeTime.ts';
import { HeldCallBar, IncomingCall, RoomChip, RoomStage, RecordingReady } from './rooms/RoomUi.tsx';
import { Desk, ReminderCards } from './views/Desk.tsx';
import { startDesk, useDesk } from './desk/store.ts';
import { startOrg } from './org/store.ts';
import { startWork } from './work/store.ts';
import { DayArc, DayMenu } from './work/WorkUi.tsx';
import { startCalendar } from './calendar/store.ts';
import { ShareDialog, parseShare } from './views/ShareDialog.tsx';
import { GuestWelcome } from './chat/SpaceGuests.tsx';
import { ShortcutsSheet } from './views/Shortcuts.tsx';
import { MdPreview } from './chat/MdPreview.tsx';
import { LinkedFiles, openFileLink } from './chat/linkcards.tsx';
import { requestOpen } from './chat/deeplinks.ts';
import { SearchView, type SearchInit } from './views/Search.tsx';
import type { ShareRequest } from './views/ShareDialog.tsx';
import { CalendarView, MeetingCards } from './calendar/CalendarView.tsx';
import { setHubFeatures, setMinimized, setSelfUser, startCalls } from './rooms/engine.ts';
import { startMeetLive } from './meet/live.ts';
import { openKnocks, startKnocks } from './meet/knocks.ts';
import { KnockCards, LobbyBell } from './meet/LobbyBell.tsx';
import { RecapHost } from './meet/threadcards.tsx';
import { joinAny, openWebinar, startWebinars } from './meet/webinar/store.ts';
import { lensesFor, mayOpen } from './guest.ts';
import { WebinarSeat } from './meet/webinar/Seat.tsx';
import { openRecording } from './meet/shelf.ts';
import { parseMeetingId } from '@dex/core';
import { AddToolHost } from './bots/AddTool.tsx';
import { startBotMarks } from './bots/BotMark.tsx';
import { BotMakerHost } from './bots/maker/host.tsx';
import { NetSheetsHost } from './bots/net/host.tsx';
import { AssistHost, HelpMenuItems, helpCommands, openHelp } from './help/AssistHost.tsx';
import { tr } from './i18n/index.ts';
import { NibButton, NibHost, openNib } from './nib/NibHost.tsx';
import { firstWeekDid } from './nib/store.ts';
import { NoticeBanner, NoticeHost } from './notices/Host.tsx';
import { openNotice, startNotices, useNotices, waitingForMe } from './notices/store.ts';
import { requestFloor } from './orgscape/seating/store.ts';
import { G_KEYS, keyFor, keyHint, keyText, lensFallback, pressed, typingIn, useKeys } from './chat/keys.ts';
// last: the drawing-office layer decides the shape of the shared controls (after every screen's own sheet)
import './drawing.css';

// the Control room is used by a few people now and then: load it when opened
const Admin = lazy(() => import('./views/Admin.tsx').then((m) => ({ default: m.Admin })));
// the Meet lens loads when it is first opened
const MeetLens = lazy(() => import('./meet/MeetLens.tsx'));
// the notice board's register loads when the Notices lens is first opened
const NoticeBoardLens = lazy(() => import('./notices/Board.tsx'));
const AutomationsSheet = lazy(() => import('./flows/FlowsPanel.tsx').then((m) => ({ default: m.AutomationsSheet })));

export type Lens = 'pulse' | 'direct' | 'spaces' | 'desk' | 'calendar' | 'directory' | 'meet' | 'notices';
export type SheetName = 'preferences' | 'control' | 'search' | null;
/** Kept for older call sites: a section is a lens or a sheet. */
export type Section = Lens | 'admin' | 'settings' | 'home' | 'people';

function useAppState(): AppState | null {
  const [state, setState] = useState<AppState | null>(null);
  useEffect(() => {
    let alive = true;
    const take = (s: AppState) => setState((prev) => keepUnchanged(prev, s));
    void window.dex.getState().then((s) => { if (alive) take(s); });
    const off = window.dex.onState(take);
    return () => { alive = false; off(); };
  }, []);
  return state;
}

/**
 * The main process sends the whole state again for every change (someone coming online, a status,
 * an update check), as a fresh copy. Keep the parts that did not change as they were, so the
 * screens built from them (every message's sender and tile) are not drawn again for nothing.
 */
const userJson = new WeakMap<object, string>();
const asJson = (u: object) => { let j = userJson.get(u); if (j === undefined) { j = JSON.stringify(u); userJson.set(u, j); } return j; };
const sameList = (a: readonly string[] | undefined, b: readonly string[] | undefined) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
function keepUnchanged(prev: AppState | null, next: AppState): AppState {
  const was = prev?.session;
  const now = next.session;
  if (!was || !now) return next;
  const before = new Map(was.users.map((u) => [u.id, u] as const));
  let same = was.users.length === now.users.length;
  const users = now.users.map((u, i) => {
    const old = before.get(u.id);
    if (old && asJson(old) === asJson(u)) { if (was.users[i] !== old) same = false; return old; }
    same = false;
    return u;
  });
  const session = {
    ...now,
    users: same ? was.users : users,
    me: asJson(was.me) === asJson(now.me) ? was.me : now.me,
    online: sameList(was.online, now.online) ? was.online : now.online,
    away: sameList(was.away, now.away) ? was.away : now.away,
    inRoom: sameList(was.inRoom, now.inRoom) ? was.inRoom : now.inRoom,
    inMeeting: sameList(was.inMeeting, now.inMeeting) ? was.inMeeting : now.inMeeting,
  };
  return { ...next, session };
}

function useTheme(state: AppState | null): void {
  useEffect(() => {
    if (!state) return;
    const root = document.documentElement;
    root.dataset.platform = state.platform;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      root.dataset.theme = state.settings.theme === 'system' ? (media.matches ? 'dark' : 'light') : state.settings.theme;
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [state?.settings.theme, state?.platform]);
  useEffect(() => {
    if (!state) return;
    const root = document.documentElement;
    root.dataset.density = state.settings.density ?? 'comfortable';
    // desktop zooms the window from the main process; the phone's WebView zooms here
    if (state.platform === 'android' || state.platform === 'ios-web') root.style.zoom = String((state.settings.textSize ?? 100) / 100);
    setAlertPrefs(state.settings, state.platform);
    setTimeFormat(state.settings.timeFormat);
  }, [state?.settings, state?.platform]);
}


/**
 * The title bar fits whatever it holds (lenses, the Room chip, Nib's tile, the window buttons on
 * Windows): when its parts would overlap, it first tightens the lenses, then shows them as icons, then keeps only the
 * logo and the connection dot.
 * Measured, not guessed from the window width, so a new lens or tile cannot push it off screen.
 */
function useTitlebarFit(ref: React.RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const fits = () => {
      const mid = bar.querySelector('.titlebar-mid');
      const right = bar.querySelector('.titlebar-right');
      if (!mid || !right) return true;
      const edge = right.getBoundingClientRect().left - 4;
      if (bar.scrollWidth > bar.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1) return false;
      return [...mid.children].every((c) => { const b = c.getBoundingClientRect(); return b.width === 0 || b.right <= edge; });
    };
    const fit = () => {
      frame = 0;
      bar.classList.remove('tb-tight', 'tb-icons', 'tb-min');
      for (const step of ['tb-tight', 'tb-icons', 'tb-min']) {
        if (fits()) return;
        bar.classList.add(step);
      }
    };
    const soon = () => { if (!frame) frame = requestAnimationFrame(fit); };
    fit();
    const ro = new ResizeObserver(soon);
    ro.observe(bar);
    for (const el of bar.querySelectorAll('.titlebar-mid, .titlebar-right')) ro.observe(el);
    const mo = new MutationObserver(soon);
    mo.observe(bar, { childList: true, subtree: true });
    addEventListener('resize', soon);
    return () => { ro.disconnect(); mo.disconnect(); removeEventListener('resize', soon); if (frame) cancelAnimationFrame(frame); };
  }, [ref]);
}

export function App() {
  const state = useAppState();
  useTheme(state);
  // Keep the last good session so the app stays usable (read-only) while the hub reconnects.
  const lastSession = useRef<Session | null>(null);
  if (state?.session) lastSession.current = state.session;
  const everReady = !!lastSession.current;
  const due = useConnNotice(state?.phase);
  if (state?.phase === 'ready') rememberConnected();
  // signed out (this PC left the hub, the device was turned away, or is waiting for approval again):
  // the last account's conversations, counts, notifications and taskbar count go at once
  const signedOut = !!state && (state.phase === 'welcome' || state.phase === 'pending' || state.phase === 'rejected' || state.phase === 'mismatch');
  useEffect(() => { if (signedOut) { stopChat(); stopAttention(); } }, [signedOut]);

  if (!state) return null;
  const showShell = state.phase === 'ready' || (everReady && (state.phase === 'offline' || state.phase === 'connecting'));
  // reopening the app (a phone brought back, a PC starting): a quiet splash while it reconnects,
  // "Connecting…" only if that takes a while; someone joining for the first time sees it at once
  const reopening = !showShell && !due && !!state.hub && (state.phase === 'offline' || state.phase === 'connecting') && wasConnected();
  return (
    <ToastHost>
      {showShell && lastSession.current
        ? <Shell state={state} session={state.session ?? lastSession.current} />
        : reopening ? <Splash /> : <Onboarding state={state} />}
    </ToastHost>
  );
}

/** This device has been connected before (remembered in this browser storage only, for the splash above). */
const CONNECTED_KEY = 'dex.connectedBefore';
let connectedNoted = false;
function rememberConnected(): void {
  if (connectedNoted) return;
  connectedNoted = true;
  try { localStorage.setItem(CONNECTED_KEY, '1'); } catch { /* private mode: the splash is skipped */ }
}
function wasConnected(): boolean {
  try { return localStorage.getItem(CONNECTED_KEY) === '1'; } catch { return false; }
}

function Splash() {
  return (
    <div className="splash" role="status">
      <img src={logo} alt="" />
      <span className="visually-hidden">Opening Dexterity Connect…</span>
    </div>
  );
}

/** The hub has been away for a few seconds: say so, plainly, above whatever was last shown. */
function ConnNotice({ state }: { state: AppState }) {
  return (
    <div className="conn-notice" role="status">
      <Icon name="wifi" size={16} />
      <span>
        <b>{state.phase === 'offline'
          ? state.retryInMs ? `Not connected to the office hub · trying again in ${Math.ceil(state.retryInMs / 1000)} s` : 'Not connected to the office hub · trying again…'
          : 'Reconnecting to the office hub…'}</b>
        <span className="faint"> You are seeing what was here at the last connection.</span>
      </span>
    </div>
  );
}

/** Run something once the first screen has been drawn and the page is idle (within a second). */
function afterFirstPaint(fn: () => void): () => void {
  let idle = 0;
  const frame = requestAnimationFrame(() => {
    idle = typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 1000 }) : window.setTimeout(fn, 200);
  });
  return () => { cancelAnimationFrame(frame); if (typeof cancelIdleCallback === 'function') cancelIdleCallback(idle); else clearTimeout(idle); };
}

/** How you show to others. The stored values stay available / busy / dnd / invisible. */
const AVAILABILITY: Array<{ id: Availability; label: string; hint: string }> = [
  { id: 'available', label: 'At my desk', hint: 'Notifications on' },
  { id: 'busy', label: 'Heads-down', hint: 'Focused; notifications still on' },
  { id: 'dnd', label: 'No interruptions', hint: 'No notifications or sounds' },
  { id: 'invisible', label: 'Unlisted', hint: 'You appear offline' },
];

/**
 * How you show to others, as a 2×2 board of ruled tiles. One note under the board says what the
 * tile under the pointer (or the chosen one) does, so the hints take one line instead of four.
 */
function ShowMeAs({ live, me, onPick, onFor }: { live: boolean; me: Session['me']; onPick: (a: Availability) => void; onFor: (until: number | null) => void }) {
  const [peek, setPeek] = useState<Availability | null>(null);
  const shown = AVAILABILITY.find((a) => a.id === (peek ?? me.availability)) ?? AVAILABILITY[0];
  const till = !peek && me.availabilityUntil ? `Till ${formatTime(me.availabilityUntil)}` : null;
  return (
    <div className="show-as" role="group" aria-label="Show me as">
      <div className="menu-label label">Show me as</div>
      <div className="show-as-grid" onMouseLeave={() => setPeek(null)}>
        {AVAILABILITY.map((a) => (
          <button key={a.id} role="menuitemradio" aria-checked={me.availability === a.id} className="show-as-tile" disabled={!live} aria-label={`${a.label}: ${a.hint}`}
            onMouseEnter={() => setPeek(a.id)} onFocus={() => setPeek(a.id)} onBlur={() => setPeek(null)} onClick={() => onPick(a.id)}>
            <span className={`avail-ring ${a.id}`} /><span className="show-as-label">{a.label}</span>
          </button>
        ))}
      </div>
      <div className="show-as-note"><span className={peek && peek !== me.availability ? 'peek' : ''}>{shown.label}</span> · {till ?? shown.hint}</div>
      {me.availability !== 'available' && (
        <div className="avail-for" role="group" aria-label="How long">
          {statusDurations().map((d) => <button key={d.label} className="when-chip" onClick={() => onFor(d.until)}>{d.label}</button>)}
        </div>
      )}
    </div>
  );
}

/** How long a status lasts: till lunch, till the office closes, the rest of today, or until changed. */
function statusDurations(now = new Date()): Array<{ label: string; until: number | null }> {
  const out: Array<{ label: string; until: number | null }> = [];
  const lunch = todayAt(LUNCH[0], LUNCH[1], now);
  const close = todayAt(CLOSE[0], CLOSE[1], now);
  if (now.getTime() < lunch - 10 * 60_000) out.push({ label: `Till lunch · ${hm(lunch)}`, until: lunch });
  if (now.getTime() < close - 10 * 60_000) out.push({ label: `Till ${hm(close)}`, until: close });
  out.push({ label: 'Rest of today', until: endOfToday(now) }, { label: 'Until I change it', until: null });
  return out;
}

const LENSES: Array<{ id: Lens; label: string; icon: IconName }> = [
  { id: 'pulse', label: 'Pulse', icon: 'pulse' },
  { id: 'direct', label: 'Direct', icon: 'direct' },
  { id: 'spaces', label: 'Spaces', icon: 'grid' },
  { id: 'desk', label: 'Desk', icon: 'desk' },
  { id: 'calendar', label: 'Calendar', icon: 'calendar' },
  { id: 'directory', label: 'Directory', icon: 'card' },
  { id: 'meet', label: 'Meet', icon: 'video' },
  { id: 'notices', label: 'Notices', icon: 'notice' },
];

/** The phone's lens strip: at most five, with Direct and Spaces sharing one Switchboard. */
const PHONE_LENSES: Array<{ id: Lens; label: string; icon: IconName }> = [
  { id: 'pulse', label: 'Pulse', icon: 'pulse' },
  { id: 'direct', label: 'Switchboard', icon: 'direct' },
  { id: 'desk', label: 'Desk', icon: 'desk' },
  { id: 'calendar', label: 'Calendar', icon: 'calendar' },
  { id: 'directory', label: 'Directory', icon: 'card' },
];
const isTalk = (l: Lens) => l === 'direct' || l === 'spaces';

/** Badges on lenses: amber count of mentions, teal dot for unread. */
function useLensBadges(): Record<Lens, { mentions: number; unread: boolean }> {
  const conversations = useChat((s) => s.conversations);
  const due = useDesk((s) => s.ringing.length);
  const notices = waitingForMe(useNotices((s) => s.list)).length;
  const out: Record<Lens, { mentions: number; unread: boolean }> = {
    pulse: { mentions: 0, unread: false }, direct: { mentions: 0, unread: false }, spaces: { mentions: 0, unread: false },
    desk: { mentions: due, unread: false }, calendar: { mentions: 0, unread: false }, directory: { mentions: 0, unread: false }, meet: { mentions: 0, unread: false }, notices: { mentions: notices, unread: false },
  };
  for (const c of conversations.values()) {
    const k: Lens = c.kind === 'space' ? 'spaces' : 'direct';
    // in Direct conversations every message is meant for you
    out[k].mentions += c.kind === 'direct' && !c.muted ? c.unread : c.mentions;
    if (c.unread && !c.muted) out[k].unread = true;
  }
  return out;
}

/** The teal underline that slides to the current lens. */
function useInk(current: string): { refs: React.RefObject<Map<string, HTMLButtonElement>>; ink: { left: number; width: number } } {
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const [ink, setInk] = useState({ left: 0, width: 0 });
  useLayoutEffect(() => {
    const place = () => { const el = refs.current.get(current); if (el) setInk({ left: el.offsetLeft + 10, width: el.offsetWidth - 20 }); };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [current]);
  return { refs, ink };
}

function LensBar({ lens, setLens, onGoTo, lenses }: { lens: Lens; setLens: (l: Lens) => void; onGoTo: () => void; lenses: typeof LENSES }) {
  const badges = useLensBadges();
  useKeys();
  const { refs, ink } = useInk(lens);
  return (
    <nav className="lens-bar" aria-label="Sections">
      {lenses.map((l, i) => (
        <button key={l.id} ref={(el) => { if (el) refs.current.set(l.id, el); }} className="lens"
          aria-current={lens === l.id ? 'page' : undefined} title={keyFor(`lens:${l.id}`, lensFallback(i)) ? `${l.label} (${keyText(keyFor(`lens:${l.id}`, lensFallback(i)))})` : l.label} onClick={() => setLens(l.id)}>
          <Icon name={l.icon} size={17} /><span className="lens-label">{l.label}</span>
          {badges[l.id].mentions > 0 ? <span className="badge">{badges[l.id].mentions}</span> : badges[l.id].unread ? <span className="lens-tick" aria-label="unread" /> : null}
        </button>
      ))}
      <span className="lens-ink" style={{ transform: `translateX(${ink.left}px)`, width: ink.width }} />
      <button className="goto" onClick={onGoTo} aria-label={`Go to a person, conversation or command${keyFor('goto') ? ` (${keyText(keyFor('goto'))})` : ''}`} title="Go to a person, conversation or command">
        <span className="goto-label">Go to</span><span className="goto-caret" aria-hidden="true">▸</span>{keyFor('goto') && <span className="goto-hint">{keyHint(keyFor('goto'))}</span>}
      </button>
    </nav>
  );
}

/** Phones: a bottom strip of at most five lenses with the same sliding teal underline. */
function LensStrip({ lens, setLens, onTalkAgain }: { lens: Lens; setLens: (l: Lens) => void; onTalkAgain: () => void }) {
  const badges = useLensBadges();
  const cur = isTalk(lens) ? 'direct' : lens;
  const { refs, ink } = useInk(cur);
  return (
    <nav className="lens-dock" aria-label="Sections">
      {PHONE_LENSES.map((l) => {
        const b = l.id === 'direct' ? { mentions: badges.direct.mentions + badges.spaces.mentions, unread: badges.direct.unread || badges.spaces.unread } : badges[l.id];
        return (
          <button key={l.id} ref={(el) => { if (el) refs.current.set(l.id, el); }} className="lens" aria-current={cur === l.id ? 'page' : undefined}
            onClick={() => { if (l.id === 'direct' && isTalk(lens)) onTalkAgain(); else setLens(l.id); }}>
            <span className="lens-ico"><Icon name={l.icon} size={20} />{b.mentions > 0 ? <span className="badge">{b.mentions}</span> : b.unread ? <span className="lens-tick" /> : null}</span>
            {l.label}
          </button>
        );
      })}
      <span className="lens-ink" style={{ transform: `translateX(${ink.left}px)`, width: ink.width }} />
    </nav>
  );
}

/**
 * Choosing the Direct or Spaces lens on a PC shows a conversation of that kind: the Pane that
 * already has one gets focus, otherwise the latest one opens in the focused Pane.
 */
function showKind(kind: 'direct' | 'space'): void {
  if (!window.matchMedia('(min-width: 721px)').matches) return;
  const p = panesNow();
  const convs = chatState().conversations;
  if (p.ids.length && convs.get(p.ids[p.focus])?.kind === kind) return;
  const at = p.ids.findIndex((id) => convs.get(id)?.kind === kind);
  if (at >= 0) { focusPane(at); return; }
  const latest = [...convs.values()].filter((c) => c.joined && c.kind === kind && !c.archived)
    .sort((a, b) => (b.lastMessage?.createdAt ?? b.createdAt) - (a.lastMessage?.createdAt ?? a.createdAt))[0];
  if (latest) openInPane(latest.id);
}

function Shell({ state, session }: { state: AppState; session: Session }) {
  const titlebar = useRef<HTMLElement>(null);
  useTitlebarFit(titlebar);
  const [lens, setLensRaw] = useState<Lens>('pulse');
  // what the hub refuses a guest is not offered to one (guest.ts)
  const guest = session.me.role === 'guest';
  const lenses = useMemo(() => lensesFor(guest, LENSES), [guest]);
  // the Switchboard's lens chip follows the Direct and Spaces lenses, and they follow it
  const [chip, setChipRaw] = useState<Chip>('all');
  const setLens = (l: Lens) => {
    if (!mayOpen(guest, l)) return;
    setLensRaw(l);
    if (l === 'direct') { setChipRaw('people'); showKind('direct'); }
    else if (l === 'spaces') { setChipRaw((c) => (c === 'projects' ? c : 'spaces')); showKind('space'); }
  };
  const setChip = (c: Chip) => {
    setChipRaw(c);
    if (c === 'people') setLensRaw('direct');
    else if (c === 'spaces' || c === 'projects') setLensRaw('spaces');
  };
  const [sheet, setSheet] = useState<SheetName>(null);
  const [palette, setPalette] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [searchInit, setSearchInit] = useState<SearchInit>({});
  const openSearch = (init: SearchInit) => { setSearchInit(init); setSheet('search'); setPalette(false); firstWeekDid('search'); };
  const [menu, setMenu] = useState(false);
  const meBtn = useRef<HTMLButtonElement>(null);
  const meMenu = useRef<HTMLDivElement>(null);
  // your own menu: the first item takes the keyboard; a click outside closes it and focus returns to your tile
  useEffect(() => {
    if (!menu) return;
    meMenu.current?.querySelector<HTMLElement>('[role^="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    const down = (e: MouseEvent) => { if (!meMenu.current?.contains(e.target as Node) && !meBtn.current?.contains(e.target as Node)) setMenu(false); };
    window.addEventListener('mousedown', down);
    const menuEl = meMenu.current;
    return () => { window.removeEventListener('mousedown', down); if (!document.activeElement || document.activeElement === document.body || menuEl?.contains(document.activeElement)) meBtn.current?.focus({ preventScroll: true }); };
  }, [menu]);
  const [query, setQuery] = useState('');
  const [focusUser, setFocusUser] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [share, setShare] = useState<ShareRequest | null>(null);
  const conversations = useChat((s) => s.conversations);
  const usersRef = useRef(session.users);
  usersRef.current = session.users;

  // messaging: load on sign-in, reload after reconnecting
  useEffect(() => { loadDrafts(); }, []);
  useEffect(() => {
    if (state.phase !== 'ready') return;
    // (each start loads its lists once; the Desk's, large and not on the first screen, after it is drawn)
    void startChat(session.me.id, () => usersRef.current);
    // the taskbar count, the tray, the reminder and "While you were away" (attention.tsx)
    let byId: { of: PublicUser[]; map: Map<string, PublicUser> } | null = null;
    if (!isPhonePlatform(state.platform)) startAttention(session.me.id, () => (byId?.of === usersRef.current ? byId.map : (byId = { of: usersRef.current, map: new Map(usersRef.current.map((u) => [u.id, u] as const)) }).map));
    const desk = afterFirstPaint(() => {
      void startDesk(session.me.id, () => usersRef.current);
      // the Meet lens's code, read while nothing else is going on, so its first opening is quick
      setTimeout(() => void import('./meet/MeetLens.tsx').catch(() => {}), 3000);
    });
    void startOrg();
    startPolicy();
    startEmoji();
    if (session.me.role !== 'guest') void startWork(session.me.id);
    void startCalendar(session.me.id, () => usersRef.current);
    setSelfUser(session.me.id);
    startCalls(session.deviceId, (t, b) => window.dex.notify(tr(t), tr(b)), (id) => usersRef.current.find((u) => u.id === id)?.displayName ?? 'Someone');
    startMeetLive((id) => usersRef.current.find((u) => u.id === id)?.displayName ?? 'Someone', () => session.me.id);
    // who waits in the lobbies of meetings you host, wherever you are in the app
    if (session.me.role !== 'bot') startKnocks();
    startWebinars();
    startBotMarks();
    if (session.me.role !== 'guest' && session.me.role !== 'bot') startNotices();
    return desk;
  }, [state.phase, session.me.id, session.deviceId, session.me.role === 'guest']); // made a member (or a guest) while signed in: as after signing in
  // what the hub can do, again after each sign-in (an office hub updates itself overnight)
  const hubFeatures = (session.hub.features ?? []).join();
  useEffect(() => { setHubFeatures(session.hub.features); }, [hubFeatures]);

  // the lens and chip now, for handlers kept from an earlier render (links, events)
  const now = useRef({ lens, chip });
  now.current = { lens, chip };
  const openConversation = (id: string, kind: 'direct' | 'space') => {
    openInPane(id);
    const { lens: l, chip: c } = now.current;
    // stay on the Switchboard's current chip when it already shows this conversation
    if (!isTalk(l) || (c !== 'all' && (kind === 'space') !== (c !== 'people'))) setLens(kind === 'space' ? 'spaces' : 'direct');
    setSheet(null);
  };
  /** Open a conversation and scroll to (or open the side-track of) a message. */
  const jump = (convId: string, messageId?: string, parentId?: string | null) => {
    const c = chatState().conversations.get(convId) ?? conversations.get(convId);
    // say so rather than do nothing (a thread left, removed, or not on this device yet)
    if (!c) { window.dispatchEvent(new CustomEvent('dex-toast', { detail: 'That conversation is not on this device. You may have left it, or it is still arriving.' })); return; }
    // a Room on screen folds into the title bar, so the thread it opens is seen
    setMinimized(true);
    openConversation(c.id, c.kind);
    if (messageId) setTimeout(() => window.dispatchEvent(new CustomEvent('dex-jump', { detail: { convId, messageId, parentId: parentId ?? null } })), 120);
  };
  // a recording kept on the hub (or another meeting surface) asks for the Meet lens
  useEffect(() => {
    const on = (e: Event) => { if ((e as CustomEvent).detail === 'meet') { setLens('meet'); setSheet(null); } };
    window.addEventListener('dex-open-lens', on);
    return () => window.removeEventListener('dex-open-lens', on);
  });
  // the Control room's Reports opens the reported message
  useEffect(() => {
    const on = (e: Event) => { const d = (e as CustomEvent).detail as { convId: string; messageId: string; parentId?: string | null }; if (chatState().conversations.has(d.convId)) jump(d.convId, d.messageId, d.parentId); else window.dispatchEvent(new CustomEvent('dex-toast', { detail: 'You are not in that conversation' })); };
    window.addEventListener('dex-open-message', on);
    return () => window.removeEventListener('dex-open-message', on);
  });
  // the conversation header's search button
  useEffect(() => {
    // a conversation id (its header's search), or a query (a #tag clicked in a message)
    const onSearch = (e: Event) => { const d = (e as CustomEvent).detail as string | SearchInit; openSearch(typeof d === 'string' ? { convId: d } : d); };
    window.addEventListener('dex-search', onSearch);
    return () => window.removeEventListener('dex-search', onSearch);
  }, []);
  // other parts of the app open a conversation by id (Take to Direct, links)
  useEffect(() => {
    const onOpen = (e: Event) => { const c = chatState().conversations.get(String((e as CustomEvent).detail)); if (c) openConversation(c.id, c.kind); };
    window.addEventListener('dex-open', onOpen);
    return () => window.removeEventListener('dex-open', onOpen);
  }, []);
  const messagePerson = async (userId: string) => {
    if (userId === session.me.id) return;
    try {
      const c = await window.dex.request('conv.create', { kind: 'direct', members: [userId] });
      addConversation(c);
      openConversation(c.id, 'direct');
    } catch { /* offline */ }
  };
  const isAdmin = session.me.role === 'owner' || session.me.role === 'admin';
  const live = state.phase === 'ready';
  const online = new Set(session.online);
  setPresenceSource(live ? session.online : [], session.away ?? [], session.users, session.inRoom ?? [], session.inMeeting ?? []);
  const toast = useToast();
  const setAvailability = (availability: Availability, until: number | null = null) => {
    void window.dex.request('me.update', { availability, until }).then(() => toast(`Shown as ${AVAILABILITY.find((a) => a.id === availability)!.label}${until ? ` till ${formatTime(until, { weekday: until - Date.now() > 20 * 3600_000 ? 'short' : undefined })}` : ''}`)).catch((e: Error) => toast(e.message, true));
  };
  const [ooo, setOoo] = useState(false);

  // admins see a live count of devices waiting for approval
  useEffect(() => {
    if (!isAdmin || !live) return;
    const refresh = () => window.dex.request('admin.devices')
      .then((d) => setPendingCount(d.filter((x) => x.status === 'pending').length))
      .catch(() => {});
    void refresh();
    return window.dex.onHubEvent((name) => { if (name === 'admin.pending' || name === 'device.updated') void refresh(); });
  }, [isAdmin, live]);

  const soundRef = useRef(state.settings.sound);
  useEffect(() => { soundRef.current = state.settings.sound; }, [state.settings.sound]);
  // keyboard: the keys people chose (Shortcuts sheet) for Go to, Search, Preferences, sounds and the
  // lenses; G then a letter outside text fields; Ctrl+/ shortcuts; text size; Esc closes
  const gAt = useRef(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return; // the Dock and dialogs keep their own keys
      if (e.key === 'Escape') { setMenu(false); if (!palette) setSheet(null); }
      if (e.altKey && !e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const rows = [...document.querySelectorAll<HTMLButtonElement>('.sb-row')].filter((r) => r.offsetParent);
        if (!rows.length) return;
        e.preventDefault();
        const at = rows.findIndex((r) => r.classList.contains('active'));
        const next = rows[at < 0 ? 0 : (at + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length];
        next.click(); next.scrollIntoView({ block: 'nearest' });
        return;
      }
      // G then a letter: only where nobody is typing and no dialog is open
      if (!e.ctrlKey && !e.altKey && !e.metaKey && !typingIn(e.target) && !palette && !document.querySelector('.scrim')) {
        const letter = e.key.toUpperCase();
        if (gAt.current && Date.now() - gAt.current < 1500) {
          gAt.current = 0;
          const to = G_KEYS.find((g) => g.letter === letter)?.lens;
          const l = to ? lenses.find((x) => x.id === to) : undefined;
          if (l) { e.preventDefault(); setLens(l.id); setSheet(null); }
          return;
        }
        if (letter === 'G' && !e.shiftKey) { gAt.current = Date.now(); return; }
      }
      if (pressed(e, keyFor('goto'))) { e.preventDefault(); setPalette(true); return; }
      if (pressed(e, keyFor('search'))) { e.preventDefault(); openSearch({}); return; }
      if (pressed(e, keyFor('prefs'))) { e.preventDefault(); setSheet('preferences'); return; }
      if (pressed(e, keyFor('mute'))) {
        // quiet or bring back notification sounds (read the latest, a quick second press must undo the first)
        e.preventDefault();
        const cur = soundRef.current;
        let back: MessageSound = 'chime';
        try { back = (localStorage.getItem('dex-sound-before-mute') as MessageSound | null) ?? 'chime'; } catch { /* storage off */ }
        if (cur !== 'none') { try { localStorage.setItem('dex-sound-before-mute', cur); } catch { /* storage off */ } }
        soundRef.current = cur === 'none' ? back : 'none';
        void window.dex.setSettings({ sound: soundRef.current });
        toast(cur === 'none' ? 'Sounds back on' : `Sounds quiet · ${keyText(keyFor('mute'))} brings them back`);
        return;
      }
      const lensAt = lenses.findIndex((l, i) => pressed(e, keyFor(`lens:${l.id}`, lensFallback(i))));
      if (lensAt >= 0) { e.preventDefault(); setLens(lenses[lensAt].id); setSheet(null); return; }
      if (!e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === '=' || k === '+' || k === '-' || k === '0') {
        e.preventDefault();
        const sizes = [90, 100, 110, 125] as const;
        const i = sizes.indexOf(state.settings.textSize ?? 100);
        const next = k === '0' ? 100 : sizes[Math.max(0, Math.min(sizes.length - 1, (i < 0 ? 1 : i) + (k === '-' ? -1 : 1)))];
        void window.dex.setSettings({ textSize: next });
      }
      else if (k === '/') { e.preventDefault(); setShortcuts(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [palette, state.settings.sound, lens, chip]); // eslint-disable-line react-hooks/exhaustive-deps

  // dexconnect://people/<id>, dexconnect://floor/<seat>, dexconnect://admin, dexconnect://settings
  // one of my devices was added with a pairing code: tell me, in case it was not me
  useEffect(() => window.dex.onHubEvent((name, data) => {
    if (name !== 'me.devicePaired') return;
    const host = (data as { hostname?: string }).hostname ?? 'A new device';
    window.dex.notify(tr('A device was added to your account'), tr(`${host} is now signed in as you. Not you? Remove it in Preferences → Your devices.`), 'dexconnect://settings');
  }), []);

  // what was shared (Explorer's Send to, another office tool) before this window was signed in
  useEffect(() => {
    void window.dex.takeShare?.(true).then((u) => { const r = u ? parseShare(u) : null; if (r) setShare(r); }).catch(() => {});
    return () => { void window.dex.takeShare?.(false).catch(() => {}); };
  }, []);

  // a reply typed in a message notification, or Mark read there (docs/NOTIFICATION-REPLY.md)
  useEffect(() => {
    const offs = [window.dex.onNotifyReply?.(replyFromNotification), window.dex.onNotifyRead?.((r) => markReadUpTo(r.convId, r.messageId))];
    return () => { for (const off of offs) off?.(); };
  }, []);

  // Windows focus on → No interruptions, "Focus on this PC"; off → what you had (docs/WINDOWS-FOCUS.md)
  useEffect(() => {
    if (!window.dex.onWindowsFocus) return;
    const key = `dex.windowsFocus.${session.hub.id}.${session.me.id}`;
    const step = (on: boolean | null) => {
      const me = usersRef.current.find((u) => u.id === session.me.id);
      if (on === null || !me) return;
      let held: Held | null = null;
      try { held = JSON.parse(localStorage.getItem(key) ?? 'null') as Held | null; } catch { /* nothing held */ }
      const r = followFocus(on, me, held);
      const keep = () => { if (r.held) localStorage.setItem(key, JSON.stringify(r.held)); else localStorage.removeItem(key); };
      if (!r.update) { keep(); return; }
      // what is held changes only once the hub has the new status
      void window.dex.request('me.update', r.update).then(keep, () => {});
    };
    void window.dex.windowsFocus?.().then(step).catch(() => {});
    return window.dex.onWindowsFocus(step);
  }, [session.hub.id, session.me.id]);

  // links from other apps and notifications (through the main process), and the app's own (phones)
  useEffect(() => {
    const route = (url: string) => {
      const shareReq = parseShare(url);
      if (shareReq) { setShare(shareReq); return; }
      const m = url.match(/^dexconnect:\/\/([a-z]+)\/?([\w-]*)\/?([\w-]*)/i);
      if (!m) return;
      const target = m[1].toLowerCase();
      if (target === 'message' && m[2]) {
        if (conversations.has(m[2])) jump(m[2], m[3] || undefined);
        else window.dispatchEvent(new CustomEvent('dex-toast', { detail: 'That message is in a conversation you are not part of' }));
        return;
      }
      if (target === 'people' || target === 'directory') { setLens('directory'); if (m[2]) setFocusUser(m[2]); }
      else if (target === 'admin' && isAdmin) { if (m[2]) requestAdminTab(m[2]); setSheet('control'); }
      else if (target === 'settings') setSheet('preferences');
      else if (target === 'conversation' && m[2]) { const c = conversations.get(m[2]); if (c) openConversation(c.id, c.kind); }
      else if (target === 'file' && m[2]) void openFileLink(url).catch((e: Error) => window.dispatchEvent(new CustomEvent('dex-toast', { detail: e.message })));
      else if (target === 'desk') { setLens('desk'); setSheet(null); if ((m[2] === 'task' || m[2] === 'reminder') && m[3]) requestOpen({ kind: 'task', id: m[3] }); }
      else if (target === 'calendar') { setLens('calendar'); setSheet(null); if (m[2] === 'event' && m[3]) requestOpen({ kind: 'event', id: m[3] }); }
      else if (target === 'recording' && m[2]) { setLens('meet'); setSheet(null); openRecording({ token: m[2] }); }
      else if (target === 'help') { setSheet(null); if (!guest) openHelp(m[2] === 'desk' ? { view: 'desk' } : { view: 'me' }); }
      else if (target === 'nib') { setSheet(null); if (!guest) openNib(m[2] === 'wrap' ? { v: 'wrap' } : m[2] === 'leave' ? { v: 'leave' } : { v: 'home' }); }
      else if (target === 'pulse') { setLens('pulse'); setSheet(null); }
      else if (target === 'search') openSearch({});
      else if (target === 'floor') { setLens('directory'); setSheet(null); if (m[2] && !guest) requestFloor(m[2]); }
      else if (target === 'notices' && !guest) { setLens('notices'); setSheet(null); if (m[2]) openNotice(m[2]); }
      // a notification about someone waiting: the indicator's list opens (Admit and Decline are there)
      else if (target === 'lobby') { setSheet(null); openKnocks(true); }
      // a meeting chat notification: back to the Room, its Chat tab open
      else if (target === 'meetchat') { setSheet(null); window.dispatchEvent(new CustomEvent('dex-meet-chat')); }
      else if (target === 'meet') {
        setLens('meet'); setSheet(null);
        const id = parseMeetingId(m[2] ?? '');
        if (id) void joinAny(id, false).catch((e: Error) => window.dispatchEvent(new CustomEvent('dex-toast', { detail: e.message })));
      }
      else if (target === 'webinar' && /^\d{9}$/.test(m[2] ?? '')) {
        setLens('meet'); setSheet(null);
        if (m[3] === 'survey') openWebinar(m[2], 'survey');
        else void joinAny(m[2], false).catch((e: Error) => window.dispatchEvent(new CustomEvent('dex-toast', { detail: e.message })));
      }
      else setLens('pulse');
    };
    const onLocal = (e: Event) => route(String((e as CustomEvent).detail));
    window.addEventListener('dex-deeplink', onLocal);
    const off = window.dex.onDeepLink(route);
    return () => { off(); window.removeEventListener('dex-deeplink', onLocal); };
  }, [isAdmin, conversations]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (s: Section) => {
    if (s === 'admin') setSheet('control');
    else if (s === 'settings') setSheet('preferences');
    else setLens(s === 'people' || s === 'directory' ? 'directory' : s === 'desk' || s === 'calendar' || s === 'meet' || s === 'notices' ? s : 'pulse');
  };

  // a quick reconnect is not news: the pill keeps its last look until the hub has been away a while
  const connDue = useConnNotice(state.phase);
  const lastVia = useRef(state.via);
  if (state.phase === 'ready') lastVia.current = state.via;
  const via = state.phase === 'ready' ? state.via : connDue ? undefined : lastVia.current;
  const conn = state.phase === 'ready' || !connDue
    ? { warn: false, text: via === 'remote' ? `${session.hub.name} · via the internet` : session.hub.name }
    : state.phase === 'offline'
      ? { warn: true, text: `Reconnecting${state.retryInMs ? ` in ${Math.ceil(state.retryInMs / 1000)}s` : '…'}` }
      : { warn: true, text: 'Connecting…' };

  const users = useMemo(() => new Map(session.users.map((u) => [u.id, u] as const)), [session.users]);
  const commands = useMemo(() => [
    ...[...conversations.values()].filter((c) => c.joined).map((c) => ({
      id: `conv-${c.id}`, label: convTitle(c, users, session.me.id), icon: kindIcon(c) as IconName,
      hint: kindLabel(c) ?? 'Direct', run: () => openConversation(c.id, c.kind),
    })),
    ...(guest ? [] : [{ id: 'new-space', label: 'Create a Space', icon: 'plus' as IconName, run: () => setLens('spaces') }]),
    { id: 'search', label: 'Search messages and files', icon: 'search' as IconName, hint: keyText(keyFor('search')) || 'Search', run: () => openSearch({}) },
    { id: 'shortcuts', label: 'Keyboard shortcuts', icon: 'info' as IconName, hint: 'Ctrl+/', run: () => setShortcuts(true) },
    { id: 'go-pulse', label: 'Go to Pulse', icon: 'pulse' as IconName, run: () => setLens('pulse') },
    { id: 'go-desk', label: 'Go to Desk: reminders, kept messages, sends waiting', icon: 'desk' as IconName, run: () => setLens('desk') },
    { id: 'go-calendar', label: 'Go to Calendar', icon: 'calendar' as IconName, run: () => setLens('calendar') },
    { id: 'go-directory', label: 'Go to Directory', icon: 'card' as IconName, run: () => setLens('directory') },
    { id: 'go-meet', label: 'Go to Meet: start or join a meeting', icon: 'video' as IconName, run: () => setLens('meet') },
    ...(session.me.role !== 'guest' ? [{ id: 'go-notices', label: 'Go to the notice board: policies, circulars, holidays', icon: 'notice' as IconName, run: () => setLens('notices') }] : []),
    ...(session.me.role !== 'guest' ? [
      { id: 'nib', label: 'Tell Nib: work in plain words, reminders, who’s in', icon: 'nib' as IconName, hint: 'Ctrl+Alt+N', run: () => openNib() },
      { id: 'nib-wrap', label: 'Wrap up my day: send my day sheet', icon: 'daysheet' as IconName, run: () => openNib({ v: 'wrap' }) },
      { id: 'nib-leave', label: 'Going on leave: tell everyone at once', icon: 'calendar' as IconName, run: () => openNib({ v: 'leave' }) },
    ] : []),
    ...(guest ? [] : helpCommands()),
    { id: 'prefs', label: 'Open Preferences', icon: 'settings' as IconName, run: () => setSheet('preferences') },
    ...(isAdmin ? [{ id: 'control', label: 'Open Control room', icon: 'shield' as IconName, run: () => setSheet('control') }] : []),
    { id: 'updates', label: 'Check for updates', icon: 'refresh' as IconName, run: () => void window.dex.checkForUpdates() },
  ], [isAdmin, conversations, users, session.me.id, lens, chip]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="frame">
      <header className="titlebar" ref={titlebar}>
        <div className="brand"><img src={logo} alt="" /><span>Dexterity Connect</span></div>
        <div className="titlebar-mid">
          <LensBar lenses={lenses} lens={lens} setLens={(l) => { setLens(l); setSheet(null); }} onGoTo={() => setPalette(true)} />
          <RoomChip meId={session.me.id} />
          <LobbyBell />
          <button className="goto goto-phone" onClick={() => setPalette(true)} aria-label="Go to a person, conversation or command"><span className="goto-label">Go to</span><span className="goto-caret" aria-hidden="true">▸</span></button>
        </div>
        <div className="titlebar-right">
          <UpdatePill state={state} />
          <span className={`conn${conn.warn ? ' warn' : ''}${via === 'remote' && !conn.warn ? ' remote' : ''}`} role="status" aria-label={conn.text}
            title={via === 'remote' ? 'Outside the office: connected through the internet gateway, encrypted to the hub' : state.hub ? `${state.hub.host}:${state.hub.port}` : ''}>
            {via === 'remote' && !conn.warn ? <Icon name="globe" size={14} /> : <span className="pip" />}<span className="conn-text">{conn.text}</span>
          </span>
          {session.me.role !== 'guest' && session.me.role !== 'bot' && live && <NibButton />}
          <div className="me-wrap">
            <button ref={meBtn} className="me-btn" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)} title="You: status, Preferences" aria-label={`${session.me.displayName}: status and Preferences`}>
              <Avatar user={session.me} presence={live ? (session.me.availability === 'invisible' ? 'off' : presenceFor(session.me.id)) : 'off'} size="sm" />
              {session.me.role !== 'guest' && session.me.role !== 'bot' && <DayArc size={28} />}
              {isAdmin && pendingCount > 0 && <span className="badge me-badge">{pendingCount}</span>}
            </button>
            {menu && (
              <div ref={meMenu} className="menu me-menu" role="menu" aria-label="You" onKeyDown={menuKeys}>
                <div className="menu-head">
                  <Avatar user={session.me} presence={live ? (session.me.availability === 'invisible' ? 'off' : presenceFor(session.me.id)) : 'off'} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 600 }}>{session.me.displayName}</div>
                    <div className="faint" style={{ fontSize: 12 }}>{session.me.statusText ?? session.me.title ?? session.me.account}</div>
                  </div>
                  <span className="me-head-avail mono" aria-hidden="true">
                    <span className={`avail-ring ${session.me.availability}`} />{AVAILABILITY.find((a) => a.id === session.me.availability)?.label.toUpperCase()}
                  </span>
                </div>
                {/* two columns side by side: your day on the left, how you show on the right */}
                <div className={`me-cols${session.me.role !== 'guest' && session.me.role !== 'bot' && live ? '' : ' solo'}`}>
                  {session.me.role !== 'guest' && session.me.role !== 'bot' && live && <div className="me-col"><DayMenu onClose={() => setMenu(false)} /></div>}
                  <div className="me-col">
                    <ShowMeAs live={live} me={session.me} onPick={(id) => { setMenu(id !== 'available'); setAvailability(id); }}
                      onFor={(until) => { setMenu(false); setAvailability(session.me.availability, until); }} />
                    <button role="menuitem" className="me-away" disabled={!live} onClick={() => { setMenu(false); setOoo(true); }}><Icon name="calendar" size={16} />{session.me.ooo ? `Away until ${new Date(session.me.ooo.until).toLocaleDateString([], { day: 'numeric', month: 'short' })}` : 'Away from the office…'}</button>
                  </div>
                </div>
                <div className="menu-sep" />
                {session.me.role !== 'guest' && session.me.role !== 'bot' && <div className="me-help"><HelpMenuItems onDone={() => { setMenu(false); setSheet(null); }} /></div>}
                {/* the everyday doors as one ruled strip of tiles, not four full-width rows */}
                <div className="me-doors" role="group" aria-label="Open">
                  <button role="menuitem" title={keyFor('prefs') ? `Preferences (${keyHint(keyFor('prefs'))})` : 'Preferences'} onClick={() => { setSheet('preferences'); setMenu(false); }}><Icon name="settings" size={17} /><span>Preferences</span></button>
                  <button role="menuitem" title="Keyboard shortcuts (Ctrl /)" onClick={() => { setShortcuts(true); setMenu(false); }}><Icon name="info" size={17} /><span>Shortcuts</span></button>
                  {isAdmin && (
                    <button role="menuitem" title="Control room" onClick={() => { setSheet('control'); setMenu(false); }}>
                      <Icon name="shield" size={17} /><span>Control room</span>{pendingCount > 0 && <span className="badge">{pendingCount}</span>}
                    </button>
                  )}
                  <button role="menuitem" title="Check for updates" onClick={() => { void window.dex.checkForUpdates(); setSheet('preferences'); setMenu(false); }}><Icon name="refresh" size={17} /><span>Updates</span></button>
                </div>
                {window.dex.addOffice && (
                  <div className="me-offices">
                    <div className="menu-label label">Offices</div>
                    <div className="me-office-row">
                      <button role="menuitemradio" aria-checked className="office-now"><Icon name="server" size={15} />{session.hub.name}<span className="kbd">Here</span></button>
                      {(state.offices ?? []).map((o) => (
                        <button key={o.id} role="menuitemradio" aria-checked={false} onClick={() => { setMenu(false); void window.dex.switchOffice!(o.id).then(() => location.reload()); }}><Icon name="server" size={15} />{o.name}</button>
                      ))}
                      <button role="menuitem" className="me-office-add" onClick={() => { setMenu(false); void window.dex.addOffice!(); }}><Icon name="plus" size={15} />Join another…</button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>
      {connDue && <ConnNotice state={state} />}

      {/* an urgent notice takes its own row between the title bar and the lens: it pushes the lens down, never covers it */}
      <NoticeBanner />
      <main className={`stage${isTalk(lens) ? ' flush' : ''}`}>
        {state.update.justUpdated && <div className="view" style={{ paddingBottom: 0 }}><WhatsNew state={state} /></div>}
        <BatteryPrompt state={state} />
        {state.platform === 'ios-web' && window.dex.web?.standalone && <WebPushPrompt state={state} />}
        {lens === 'pulse' && <Home state={state} session={session} pendingCount={pendingCount} go={go} open={openConversation} onPerson={(id) => { setLens('directory'); setFocusUser(id); }} />}
        {isTalk(lens) && <ChatView chip={chip} setChip={setChip} state={state} session={session} />}
        {lens === 'desk' && <Desk session={session} jump={jump} />}
        {lens === 'calendar' && <CalendarView session={session} openConv={(id) => jump(id)} />}
        {lens === 'meet' && <Suspense fallback={<div className="tl-more"><span className="spinner" /></div>}><MeetLens session={session} openConv={(id) => jump(id)} /></Suspense>}
        {lens === 'notices' && <Suspense fallback={<div className="tl-more"><span className="spinner" /></div>}><NoticeBoardLens session={session} /></Suspense>}
        {lens === 'directory' && <People state={state} session={session} query={query} setQuery={setQuery} focusUser={focusUser} onMessage={(id) => void messagePerson(id)} />}
      </main>

      <LensStrip lens={lens} setLens={(l) => { if (l === 'direct') setLensRaw(chip === 'spaces' || chip === 'projects' ? 'spaces' : 'direct'); else setLens(l); setSheet(null); }}
        onTalkAgain={() => { setSheet(null); if (panesNow().ids.length) closePane(panesNow().focus); }} />
      <AwayList open={(id) => jump(id)} />

      {sheet && (
        <div className="sheet-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setSheet(null); }}>
          <SheetFrame wide={sheet === 'control'} className={sheet === 'preferences' ? 'prefs-sheet' : undefined} label={sheet === 'control' ? 'Control room' : sheet === 'search' ? 'Search' : 'Preferences'}>
            <button className="sheet-close" onClick={() => setSheet(null)} aria-label="Close" title="Close (Esc)"><Icon name="x" size={18} /></button>
            <div className="sheet-body">
              {sheet === 'preferences' && <SettingsView state={state} session={session} />}
              {sheet === 'search' && (
                <div className="view">
                  <div className="view-head"><div><h1>Search</h1></div></div>
                  <SearchView key={JSON.stringify(searchInit)} init={searchInit} users={session.users} meId={session.me.id} conversations={conversations}
                    onOpen={(convId, messageId, parentId) => jump(convId, messageId, parentId)} />
                </div>
              )}
              {sheet === 'control' && isAdmin && <Suspense fallback={<div className="tl-more"><span className="spinner" /></div>}><Admin state={state} session={session} /></Suspense>}
            </div>
          </SheetFrame>
        </div>
      )}

      <BotMakerHost session={session} />
      <NetSheetsHost session={session} />
      <AutomationsHost session={session} />
      {shortcuts && <ShortcutsSheet lenses={lenses} onClose={() => setShortcuts(false)} />}
      {palette && (
        <CommandPalette
          users={session.users}
          online={online}
          commands={commands}
          onClose={() => setPalette(false)}
          onPerson={(id) => { if (id === session.me.id) { setLens('directory'); setFocusUser(id); } else void messagePerson(id); }}
          convName={(id) => { const c = conversations.get(id); return c ? convTitle(c, users, session.me.id) : ''; }}
          onMessage={(m) => jump(m.convId, m.id, m.parentId)}
          onSearch={(q) => openSearch({ q })}
        />
      )}
      <RecordingReady />
      <MdPreview users={users} meId={session.me.id} />
      <AddToolHost />
      <LinkedFiles />
      <RoomStage users={users} meDevice={session.deviceId} meId={session.me.id}
        title={(id) => { const c = conversations.get(id); return c ? convTitle(c, users, session.me.id) : 'Room'; }}
        onOpenConversation={(id) => { const c = conversations.get(id); if (c) openConversation(c.id, c.kind); }} />
      <AssistHost session={session} users={users} live={live} />
      <NibHost session={session} users={users} live={live} />
      <NoticeHost session={session} />
      <RecapHost users={users} meId={session.me.id} jump={(c, mid) => jump(c, mid)} />
      <WebinarSeat />
      <IncomingCall users={users} title={(id) => { const c = conversations.get(id); return c ? convTitle(c, users, session.me.id) : ''; }} />
      <HeldCallBar title={(id) => { const c = conversations.get(id); return c ? convTitle(c, users, session.me.id) : ''; }} />
      {ooo && <OutOfOffice session={session} onClose={() => setOoo(false)} />}
      <ReminderCards users={users} meId={session.me.id} jump={jump} />
      <MeetingCards users={users} meId={session.me.id} />
      <KnockCards />
      {session.me.role === 'guest' && <GuestWelcome session={session} spaces={[...conversations.values()].filter((c) => c.kind === 'space' && !c.everyone && c.joined)} />}
      {share && <ShareDialog req={share} session={session} onDone={(convId) => { setShare(null); if (convId) { const c = conversations.get(convId); if (c) openConversation(c.id, c.kind); } }} />}
      <RequiredUpdate state={state} />
    </div>
  );
}

/** A control sheet from the right: it takes the keyboard while open and gives it back when it closes. */
function SheetFrame({ wide, className, label, children }: { wide: boolean; className?: string; label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useDialogFocus(ref, false);
  return <aside ref={ref} tabIndex={-1} onKeyDown={trapTab} className={`sheet${wide ? ' wide' : ''}${className ? ` ${className}` : ''}`} role="dialog" aria-modal="true" aria-label={label}>{children}</aside>;
}

function OutOfOffice({ session, onClose }: { session: Session; onClose: () => void }) {
  const toast = useToast();
  const cur = session.me.ooo;
  const [until, setUntil] = useState(() => new Date(cur?.until ?? Date.now() + 7 * 86400_000).toISOString().slice(0, 10));
  const [message, setMessage] = useState(cur?.message ?? '');
  const [delegate, setDelegate] = useState(cur?.delegateId ?? '');
  const save = (off = false) => void window.dex.request('me.update', { ooo: off ? null : { until: new Date(`${until}T23:59:00`).getTime(), message: message || null, delegateId: delegate || null } })
    .then(() => { toast(off ? 'Welcome back' : 'Away from the office is on'); onClose(); }).catch((e: Error) => toast(e.message, true));
  return (
    <Dialog title="Away from the office" onClose={onClose} narrow>
      <p className="muted" style={{ margin: 0 }}>Colleagues see this on your profile and when they message you directly.</p>
      <div className="field"><label htmlFor="ooo-until">Back on</label><input id="ooo-until" className="input" type="date" min={new Date().toISOString().slice(0, 10)} value={until} onChange={(e) => setUntil(e.target.value)} /></div>
      <div className="field"><label htmlFor="ooo-msg">Note</label><input id="ooo-msg" className="input" maxLength={300} placeholder="At the Jamnagar site, checking messages in the evening" value={message} onChange={(e) => setMessage(e.target.value)} /></div>
      <div className="field"><label htmlFor="ooo-del">For anything urgent, contact</label>
        <select id="ooo-del" className="input" value={delegate} onChange={(e) => setDelegate(e.target.value)}>
          <option value="">No one</option>
          {session.users.filter((u) => u.role !== 'bot' && u.id !== session.me.id).map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}
        </select></div>
      <div className="dialog-actions">
        <span />
        {cur && <button className="btn ghost" onClick={() => save(true)}>I'm back</button>}
        <button className="btn primary" onClick={() => save()}>{cur ? 'Update' : 'Turn on'}</button>
      </div>
    </Dialog>
  );
}

export function OfflineBanner({ state }: { state: AppState }) {
  const due = useConnNotice(state.phase);
  if (state.phase === 'ready' || !due) return null;
  return (
    <div className="offline-banner" role="status">
      <Icon name="wifi" />
      <span>{state.p2p?.active
        ? `The office hub is unreachable. Direct messages still reach colleagues on this network${state.p2p.queued ? ` (${state.p2p.queued} waiting to be added to the history)` : ''}; everything else works again once it reconnects.`
        : 'The office hub is unreachable. You can keep reading; changes will be possible again once it reconnects.'}</span>
    </div>
  );
}

/** A conversation in a window of its own (desktop: "Open in a new window"). */
export function PopoutApp({ convId }: { convId: string }) {
  const state = useAppState();
  useTheme(state);
  const lastSession = useRef<Session | null>(null);
  if (state?.session) lastSession.current = state.session;
  const session = state?.session ?? lastSession.current;
  const usersRef = useRef(session?.users ?? []);
  if (session) usersRef.current = session.users;
  const ready = state?.phase === 'ready';
  useEffect(() => {
    if (!ready || !session) return;
    void startChat(session.me.id, () => usersRef.current);
    void startDesk(session.me.id, () => usersRef.current);
    startPolicy();
    startEmoji();
  }, [ready, session?.me.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!state || !session) return;
    setPresenceSource(ready ? session.online : [], session.away ?? [], session.users, session.inRoom ?? [], session.inMeeting ?? []);
    setTimeFormat(state.settings.timeFormat);
  });
  const conv = useChat((s) => s.conversations.get(convId));
  useEffect(() => { if (conv && session) document.title = `${convTitle(conv, new Map(session.users.map((u) => [u.id, u] as const)), session.me.id)} · Dexterity Connect`; }, [conv, session]);
  if (!state || !session) return <div className="popout-wait"><span className="spinner" /></div>;
  const users = new Map(session.users.map((u) => [u.id, u] as const));
  return (
    <ToastHost>
      <div className="popout">
        <Pane convId={convId} users={users} meId={session.me.id} isAdmin={session.me.role === 'owner' || session.me.role === 'admin'} online={new Set(session.online)}
          live={ready} onBack={() => void window.dex.showMain?.(convId)} session={session} />
        <AddToolHost />
      </div>
      <AutomationsHost session={session} />
    </ToastHost>
  );
}

/** A conversation's header menu opens its Automations (in the main window and in pop-outs). */
function AutomationsHost({ session }: { session: Session }) {
  const [at, setAt] = useState<{ convId: string; flowId?: string } | null>(null);
  const convId = at?.convId ?? null;
  const setConvId = (_: null) => setAt(null);
  useEffect(() => {
    // a conversation's menu sends its id; a message's "Automation ran" mark also says which rule
    const on = (e: Event) => { const d = (e as CustomEvent).detail as string | { convId: string; flowId?: string }; setAt(typeof d === 'string' ? { convId: d } : d); };
    window.addEventListener('dex-automations', on);
    return () => window.removeEventListener('dex-automations', on);
  }, []);
  return convId ? <Suspense fallback={null}><AutomationsSheet key={at?.flowId ?? convId} convId={convId} flowId={at?.flowId} session={session} onClose={() => setConvId(null)} /></Suspense> : null;
}
