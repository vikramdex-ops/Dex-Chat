// The Switchboard: one panel for every conversation, shared by Direct and Spaces and narrowed by
// lens chips (People · Spaces · Projects). While a Pane is open it folds to a 56 px strip of tiles.
// Unread = bold name + a teal tick on the left edge; only callouts to you get an (amber) count.
import { authorOf } from './author.ts';
import { isNibConv, useNib } from '../nib/store.ts';
import { NibTile } from '../nib/NibMark.tsx';
import { memo, useCallback, useDeferredValue, useMemo, useRef, useState } from 'react';
import type { Conversation, NotifyLevel, PublicUser } from '@dex/core';
import { NOTIFY_LEVELS, NOTIFY_WORDS } from '@dex/core/groups';
import { Avatar, Icon, Popover, colorFor, initials, presenceFor, useToast } from '../ui.tsx';
import type { IconName } from '../ui.tsx';
import { plainPreview } from './format.tsx';
import { useChat } from './store.ts';
import { formatTime, useTimeFormat } from '../time.ts';
import { CONV_DRAG, openBeside, openInPane, usePanes } from './panes.ts';
import { CLOSE, LUNCH, endOfToday, hm, nextMonday, todayAt } from './officeTime.ts';
import { LoungeSection } from '../lounges/Lounges.tsx';
import { RefDropRow } from './refs.tsx';
import { useProgressive } from '../progressive.ts';
import { jobCode, kindLabel, kindTag, meetingSort, spaceKind } from './spaceKind.ts';
import { DeletedGroupsDialog, useDeletedCount } from './DeletedGroups.tsx';
import type { SpaceKind } from './spaceKind.ts';
import { GuestBadge } from './SpaceGuests.tsx';
import './groups.css';

export type Chip = 'all' | 'people' | 'spaces' | 'projects';
export const CHIPS: Array<{ id: Chip; label: string; icon: IconName }> = [
  { id: 'all', label: 'All', icon: 'rows' },
  { id: 'people', label: 'People', icon: 'direct' },
  { id: 'spaces', label: 'Spaces', icon: 'grid' },
  { id: 'projects', label: 'Projects', icon: 'drawing' },
];

/**
 * In the Projects lens: a Space with a job number such as P-12, P-12513 or J4410 (a project group,
 * or a meeting's chat with the job number in its name). See spaceKind.ts.
 */
export function isProject(c: Conversation): boolean {
  return c.kind === 'space' && !!jobCode(c);
}

const inChip = (c: Conversation, chip: Chip) =>
  chip === 'all' || (chip === 'people' ? c.kind === 'direct' : chip === 'spaces' ? c.kind === 'space' : isProject(c));

export function convTitle(c: Conversation, users: Map<string, PublicUser>, meId: string): string {
  if (c.kind === 'space') return c.name ?? 'Space';
  const others = c.members.filter((m) => m !== meId).map((m) => users.get(m)?.displayName ?? 'Someone');
  if (!others.length) return 'Just you';
  if (others.length <= 3) return others.join(', ');
  return `${others.slice(0, 2).join(', ')} and ${others.length - 2} others`;
}

export function ConvTile({ c, users, meId, size }: { c: Conversation; users: Map<string, PublicUser>; meId: string; online?: Set<string>; size?: 'sm' | 'lg' }) {
  if (c.kind === 'space') {
    const kind = spaceKind(c);
    // a meeting's chat: no letter, an outlined tile with the camera (a microphone for a webinar's backstage)
    if (kind === 'meeting') {
      const back = meetingSort(c) === 'backstage';
      return (
        <span className={`avatar meet-tile${back ? ' backstage' : ''}${size ? ` ${size}` : ''}`} aria-hidden="true" translate="no">
          <Icon name={back ? 'mic' : 'video'} size={18} />
        </span>
      );
    }
    // a group: the hatched letter square; a project group: the same, cut as a drawing sheet with its corner folded
    return (
      <span className={`avatar space-tile${kind === 'project' ? ' project-tile' : ''}${size ? ` ${size}` : ''}`} style={{ background: colorFor(c.id) }} aria-hidden="true" translate="no">
        {initials(c.name ?? 'S').slice(0, 1)}
        {kind === 'project' && <i className="tile-badge"><Icon name="drawing" size={12} /></i>}
      </span>
    );
  }
  const others = c.members.filter((m) => m !== meId);
  if (others.length === 1) {
    const u = users.get(others[0]);
    return <Avatar user={{ id: others[0], displayName: u?.displayName ?? '?' }} presence={presenceFor(others[0])} size={size} />;
  }
  // a small group: a stack of sheets with the head count on the top one
  return (
    <span className={`avatar group-tile${size ? ` ${size}` : ''}`} style={{ background: colorFor(others[0] ?? c.id) }} aria-hidden="true" translate="no">
      {initials(users.get(others[0])?.displayName ?? '?').slice(0, 1)}<small>{c.members.length}</small>
    </span>
  );
}

export function shortTime(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return formatTime(d);
  const days = Math.floor((today.setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

/** Hush choices: till lunch, till the office closes, until Monday, until unhushed. */
export function hushChoices(now = new Date()): Array<{ label: string; until: number | null; note: string }> {
  const out: Array<{ label: string; until: number | null; note: string }> = [];
  const lunch = todayAt(LUNCH[0], LUNCH[1], now);
  const close = todayAt(CLOSE[0], CLOSE[1], now);
  if (now.getTime() < lunch - 10 * 60_000) out.push({ label: 'Till lunch', until: lunch, note: hm(lunch) });
  out.push(now.getTime() < close - 10 * 60_000 ? { label: 'Till end of day', until: close, note: hm(close) } : { label: 'Till end of day', until: endOfToday(now), note: 'midnight' });
  out.push({ label: 'Until Monday', until: nextMonday(now), note: new Date(nextMonday(now)).toLocaleDateString([], { day: 'numeric', month: 'short' }) });
  out.push({ label: 'Until I turn it back on', until: null, note: '' });
  return out;
}

export function hushToast(until: number | null): string {
  if (until === null) return 'Hushed. Callouts to you still come through.';
  const d = new Date(until);
  return d.toDateString() === new Date().toDateString() ? `Hushed till ${hm(until)}` : `Hushed until ${d.toLocaleDateString([], { weekday: 'long' })}`;
}

/** The conversation list's width: dragged by its edge, kept on this device. */
const SB_KEY = 'dex-sb-width';
function applyWidth(w: number): number {
  const v = Math.max(220, Math.min(480, Math.round(w)));
  document.documentElement.style.setProperty('--sb-w', `${v}px`);
  return v;
}
try { const w = Number(localStorage.getItem(SB_KEY)); if (w) applyWidth(w); } catch { /* storage off */ }
function startResize(e: React.PointerEvent<HTMLDivElement>): void {
  const aside = (e.currentTarget.parentElement as HTMLElement);
  const left = aside.getBoundingClientRect().left;
  const el = e.currentTarget;
  el.setPointerCapture(e.pointerId);
  document.body.classList.add('resizing');
  let w = aside.offsetWidth;
  const move = (ev: PointerEvent) => { w = applyWidth(ev.clientX - left); };
  const up = () => {
    el.removeEventListener('pointermove', move);
    document.body.classList.remove('resizing');
    try { localStorage.setItem(SB_KEY, String(w)); } catch { /* storage off */ }
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up, { once: true });
}

type Sort = 'recent' | 'unread' | 'name';
const KIND_TITLES: Record<SpaceKind, string> = { group: 'Groups', project: 'Project groups', meeting: 'Meeting chats' };
const SHUT_KEY = 'dex-sb-shut-kinds';

export function Switchboard({ chip, setChip, users, meId, folded, setFolded, onNew, onBrowse }: {
  chip: Chip;
  setChip: (c: Chip) => void;
  users: Map<string, PublicUser>;
  meId: string;
  /** Folded to the 56 px tile strip. */
  folded: boolean;
  /** Folding by hand (null while nothing is open: the full list shows anyway). */
  setFolded: ((v: boolean) => void) | null;
  onNew?: () => void;
  onBrowse?: () => void;
}) {
  const conversations = useChat((s) => s.conversations);
  const ready = useChat((s) => s.ready);
  // Nib's conversation has its own row above the lists
  const nibId = useNib((s) => s.me?.botId ?? null);
  const panes = usePanes();
  const focusId = panes.ids[panes.focus] ?? null;
  const [filter, setFilter] = useState('');
  // the list follows the filter a moment behind the typing, so keys never wait for it
  const query = useDeferredValue(filter);
  const clock = useTimeFormat();
  const [showArchived, setShowArchived] = useState(false);
  // groups that were deleted and that I may still open to read (the ones I was in; all of them for an administrator)
  const [showDeleted, setShowDeleted] = useState(false);
  const deletedCount = useDeletedCount(`${conversations.size}|${showDeleted}`);
  // how the list is ordered and narrowed (kept per device)
  const [sort, setSort] = useState<Sort>(() => { try { return (localStorage.getItem('dex-sb-sort') as Sort | null) ?? 'recent'; } catch { return 'recent'; } });
  const [only, setOnly] = useState<'all' | 'unread'>('all');
  const [sortMenu, setSortMenu] = useState(false);
  const sortBtn = useRef<HTMLButtonElement>(null);
  const chooseSort = (v: Sort) => { setSort(v); setSortMenu(false); try { localStorage.setItem('dex-sb-sort', v); } catch { /* storage off */ } };
  const [menu, setMenu] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  // the row's arrow opens its menu and closes it again (a second click on the same arrow)
  const toggleMenu = useCallback((m: { id: string; anchor: HTMLElement }) => setMenu((was) => (was?.id === m.id && was.anchor === m.anchor ? null : m)), []);

  const all = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...conversations.values()]
      .filter((c) => c.joined && inChip(c, chip) && !isNibConv(c.members))
      .filter((c) => !q || convTitle(c, users, meId).toLowerCase().includes(q) || (c.topic ?? '').toLowerCase().includes(q))
      .filter((c) => only === 'all' || c.unread > 0 || c.mentions > 0 || c.id === focusId)
      .sort((a, b) => {
        if (a.everyone !== b.everyone) return a.everyone ? -1 : 1; // the Office space stays on top
        if (sort === 'name') return convTitle(a, users, meId).localeCompare(convTitle(b, users, meId));
        if (sort === 'unread') { const d = Number(b.mentions > 0) - Number(a.mentions > 0) || Number(b.unread > 0) - Number(a.unread > 0); if (d) return d; }
        return (b.lastMessage?.createdAt ?? b.createdAt) - (a.lastMessage?.createdAt ?? a.createdAt);
      });
  }, [conversations, chip, query, users, meId, sort, only, focusId, nibId]);
  const archived = all.filter((c) => c.archived);
  // a Direct conversation with one bot (an office bot, an integration, one a member made)
  const botPeer = useCallback((c: Conversation) => {
    if (c.kind !== 'direct') return null;
    const others = c.members.filter((m) => m !== meId);
    return others.length === 1 && users.get(others[0])?.role === 'bot' ? others[0] : null;
  }, [users, meId]);
  const live = all.filter((c) => !c.archived);
  // kept on top first, then each person's own drawers, then each kind of Space, people and bots
  const groups = useMemo(() => {
    const top = live.filter((c) => c.pinnedAt).sort((a, b) => (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0));
    const drawers = new Map<string, Conversation[]>();
    for (const c of live) if (!c.pinnedAt && c.section) drawers.set(c.section, [...(drawers.get(c.section) ?? []), c]);
    const rest = live.filter((c) => !c.pinnedAt && !c.section);
    const out: Array<{ title: string; items: Conversation[]; drawer?: boolean; bots?: boolean; kind?: SpaceKind }> = [];
    if (top.length) out.push({ title: 'Kept on top', items: top });
    for (const [title, items] of [...drawers].sort((a, b) => a[0].localeCompare(b[0]))) out.push({ title, items, drawer: true });
    // the Spaces of one kind, under a heading that folds (the Office stays first among the groups)
    const kind = (k: SpaceKind) => {
      const items = rest.filter((c) => spaceKind(c) === k);
      if (items.length) out.push({ title: KIND_TITLES[k], items, kind: k });
    };
    const people = () => { const items = rest.filter((c) => c.kind === 'direct' && !botPeer(c)); if (items.length) out.push({ title: 'People', items }); };
    // bots are not people: their conversations sit under a heading of their own
    const bots = () => { const items = rest.filter((c) => c.kind === 'direct' && botPeer(c)); if (items.length) out.push({ title: 'Bots and services', items, bots: true }); };
    if (chip === 'all') { kind('group'); kind('project'); people(); kind('meeting'); bots(); }
    else if (chip === 'people') { people(); bots(); }
    else if (chip === 'spaces') { kind('group'); kind('project'); kind('meeting'); }
    else { kind('project'); kind('meeting'); }
    return out;
  }, [live, chip, botPeer]);
  // which kind headings are folded (kept on this device); typing a filter, or the folded strip, shows them all
  const [shut, setShut] = useState<Set<SpaceKind>>(() => { try { return new Set(JSON.parse(localStorage.getItem(SHUT_KEY) ?? '[]') as SpaceKind[]); } catch { return new Set(); } });
  const toggleShut = (k: SpaceKind) => setShut((was) => {
    const next = new Set(was);
    if (!next.delete(k)) next.add(k);
    try { localStorage.setItem(SHUT_KEY, JSON.stringify([...next])); } catch { /* storage off */ }
    return next;
  });
  const myDrawers = useMemo(() => [...new Set([...conversations.values()].map((c) => c.section).filter((x): x is string => !!x))].sort(), [conversations]);
  const chipAttention = useMemo(() => {
    // how many things need you under each lens chip: the taskbar's rule (unread Direct messages, mentions)
    const out: Record<Chip, number> = { all: 0, people: 0, spaces: 0, projects: 0 };
    for (const c of conversations.values()) {
      if (!c.joined || c.muted && !c.mentions) continue;
      const needs = c.kind === 'direct' && !c.muted ? c.unread : c.mentions;
      if (!needs) continue;
      for (const k of CHIPS.map((x) => x.id)) if (inChip(c, k)) out[k] += needs;
    }
    return out;
  }, [conversations]);

  const row = (c: Conversation) => {
    const at = panes.ids.indexOf(c.id);
    const state = c.id === focusId ? ' active' : at >= 0 ? ' open' : '';
    // a person's beacon ring is part of the row (the row is kept while nothing about it changes)
    const one = c.kind === 'direct' ? c.members.filter((m) => m !== meId) : [];
    return <SbRow key={c.id} c={c} users={users} meId={meId} state={state} folded={folded} onMenu={toggleMenu} menuOpen={menu?.id === c.id} presence={one.length === 1 ? presenceFor(one[0]) : ''} clock={clock} />;
  };

  const label = CHIPS.find((x) => x.id === chip)!.label;
  return (
    <aside className={`switchboard${folded ? ' folded' : ''}`} aria-label="Switchboard">
      {!folded && <div className="sb-resize" role="separator" aria-orientation="vertical" aria-label="Resize the Switchboard" title="Drag to resize" onPointerDown={startResize} />}
      <div className="sb-head">
        {setFolded && (
          <button className="icon-btn sb-fold" title={folded ? 'Open the Switchboard' : 'Fold the Switchboard to tiles'} aria-expanded={!folded} onClick={() => setFolded(!folded)}>
            <Icon name="back" size={16} />
          </button>
        )}
        {!folded && <span className="label">Switchboard <span className="mono">· {live.length}</span></span>}
        <span className="sb-head-tools">
          {!folded && onBrowse && <button className="icon-btn" title="Find Spaces to join" onClick={onBrowse}><Icon name="search" size={16} /></button>}
          {onNew && <button className="icon-btn accent" title={chip === 'people' ? 'New Direct conversation' : chip === 'all' ? 'New conversation or Space' : 'New Space'} onClick={onNew}><Icon name="plus" size={16} /></button>}
        </span>
      </div>
      {!folded && (
        <>
          <div className="sb-lenses" role="group" aria-label="Show">
            {CHIPS.map((x) => (
              <button key={x.id} aria-pressed={chip === x.id} onClick={() => setChip(x.id)}
                aria-label={chipAttention[x.id] ? `${x.label}, ${chipAttention[x.id]} unread for you` : undefined}>
                {x.label}{chipAttention[x.id] > 0 && <span className="sb-lens-count mono" aria-hidden="true">{chipAttention[x.id] > 99 ? '99+' : chipAttention[x.id]}</span>}
              </button>
            ))}
          </div>
          <div className="sb-filter">
            <input className="input" placeholder={`Filter ${label === 'All' ? 'everything' : label.toLowerCase()}`} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter conversations" />
            <button className={`icon-btn sb-only${only === 'unread' ? ' on' : ''}`} title={only === 'unread' ? 'Show all' : 'Show unread only'} aria-pressed={only === 'unread'} onClick={() => setOnly(only === 'unread' ? 'all' : 'unread')}><Icon name="unread" size={15} /></button>
            <button ref={sortBtn} className="icon-btn" title="Sort" aria-haspopup="menu" onClick={() => setSortMenu(!sortMenu)}><Icon name="rows" size={15} /></button>
            {sortMenu && (
              <Popover anchor={sortBtn.current} onClose={() => setSortMenu(false)} className="menu">
                <div className="menu-label label">Sort by</div>
                {([['recent', 'Latest message'], ['unread', 'Unread first'], ['name', 'Name']] as const).map(([v, l]) => (
                  <button key={v} role="menuitemradio" aria-checked={sort === v} onClick={() => chooseSort(v)}>{sort === v ? <Icon name="check" size={15} /> : <span style={{ width: 15 }} />}{l}</button>
                ))}
              </Popover>
            )}
          </div>
        </>
      )}
      <div className="sb-list" role="list">
        {!ready && <div className="sb-empty"><span className="spinner" /></div>}
        {ready && live.length === 0 && !folded && (
          <div className="sb-empty">
            <span>{filter ? 'Nothing matches.' : only === 'unread' ? 'Nothing unread.' : chip === 'spaces' ? 'No Spaces yet.' : chip === 'projects' ? 'No project groups yet. Put a job number in a Space’s name, such as P-12513, to make it a project group.' : chip === 'people' ? 'No Direct conversations yet.' : 'Nothing here yet.'}</span>
            {filter && <button className="btn" onClick={() => setFilter('')}>Clear the filter</button>}
            {!filter && only === 'unread' && <button className="btn" onClick={() => setOnly('all')}>Show all</button>}
            {!filter && only !== 'unread' && onNew && chip !== 'projects' && <button className="btn" onClick={onNew}><Icon name="plus" size={15} />{chip === 'spaces' ? 'Create a Space' : 'Write to someone'}</button>}
          </div>
        )}
        {(chip === 'all' || chip === 'people') && !query.trim() && <NibRow folded={!!folded} focusId={focusId} />}
        {groups.map((g) => {
          const open = !g.kind || folded || !!query.trim() || !shut.has(g.kind);
          const unread = g.kind && !open ? g.items.filter((c) => c.unread > 0).length : 0;
          return (
            <div key={`${g.drawer ? 'd:' : g.kind ? 'k:' : ''}${g.title}`} className={`sb-group${g.drawer ? ' sb-drawer' : ''}${g.kind ? ' sb-kind' : ''}`}>
              {g.drawer
                ? <div className="sb-group-title label" title="Your drawer: a group of your own. Only you see it. Change it from a conversation's arrow."><Icon name="drawer" size={11} /><span translate="no">{g.title}</span><span className="sb-drawer-tag mono">DRAWER</span></div>
                : g.bots
                  ? <div className="sb-group-title label sb-bots-title" title="Automated accounts: office bots, integrations and bots people made. Not people."><Icon name="bot" size={12} /><span>{g.title}</span></div>
                  : g.kind
                    ? (
                      <button className="sb-group-title label sb-kind-title" aria-expanded={open} disabled={folded} onClick={() => toggleShut(g.kind!)}>
                        <Icon name="chevron" size={11} className="sb-kind-chev" /><span>{g.title}</span><span className="mono">· {g.items.length}</span>
                        {unread > 0 && <span className="sb-kind-unread">{`· ${unread} unread`}</span>}
                      </button>
                    )
                    : <div className="sb-group-title label">{g.title}</div>}
              {open && <Rows items={g.items} row={row} />}
            </div>
          );
        })}
        <LoungeSection folded={!!folded} />
        {archived.length > 0 && !folded && (
          <div className="sb-group">
            <button className="sb-group-title label link" onClick={() => setShowArchived(!showArchived)}>{showArchived ? 'Hide archived' : 'Show archived'} · {archived.length}</button>
            {showArchived && archived.map(row)}
          </div>
        )}
        {deletedCount > 0 && !folded && (
          <div className="sb-group">
            <button className="sb-group-title label link" onClick={() => setShowDeleted(true)}>Deleted groups · {deletedCount}</button>
          </div>
        )}
        {showDeleted && <DeletedGroupsDialog users={users} isAdmin={['owner', 'admin'].includes(users.get(meId)?.role ?? '')} onClose={() => setShowDeleted(false)} />}
      </div>
      {menu && conversations.get(menu.id) && <ConvMenu c={conversations.get(menu.id)!} anchor={menu.anchor} drawers={myDrawers} onClose={() => setMenu(null)} />}
    </aside>
  );
}

/** Nib's conversation, above the lists: always there, never in a drawer. */
function NibRow({ folded, focusId }: { folded: boolean; focusId: string | null | undefined }) {
  const me = useNib((s) => s.me);
  const c = useChat((s) => (me?.convId ? s.conversations.get(me.convId) : undefined));
  if (!me?.convId || !c) return null;
  const items = me.items.length;
  const line = me.exempt || !me.workday || !me.enabled ? 'Reminders, leave, who’s in'
    : me.day.state === 'sent' ? 'Day sheet sent' : me.day.state === 'nothing' ? 'Nothing today'
      : items === 1 ? 'Day sheet · 1 item' : `Day sheet · ${items} items`;
  const ink = me.nudge && me.nudge.level >= 2 ? 'needs' : me.nudge?.level || me.welcome ? 'quiet' : 'none';
  return (
    <div className="sb-group sb-nib-group">
      <button className={`sb-nib${c.id === focusId ? ' active' : ''}${c.unread ? ' unread' : ''}`} onClick={() => openInPane(c.id)} aria-current={c.id === focusId ? 'true' : undefined} title={folded ? 'Nib' : undefined}>
        <NibTile size={folded ? 32 : 30} ink={ink} />
        {!folded && <span className="sb-main"><span className="sb-title"><span className="sb-name" translate="no">Nib</span><span className="tag bot-tag" title="Nib is the office's companion bot, not a person">BOT</span><span className="bot-kind">Always here</span></span><span className="sb-preview">{line}</span></span>}
        {c.unread > 0 && !folded && <span className="sb-nib-new mono">{c.unread}</span>}
      </button>
    </div>
  );
}

/** A group's rows: a screenful at once, the rest over the next frames (see progressive.ts). */
function Rows({ items, row }: { items: Conversation[]; row: (c: Conversation) => React.ReactNode }) {
  return <>{useProgressive(items, 30).map(row)}</>;
}

/**
 * One conversation in the list, drawn again only when it changes (its conversation, the people,
 * whether it is open), not for every change elsewhere in a list of hundreds.
 */
const SbRow = memo(function SbRow({ c, users, meId, state, folded, onMenu, menuOpen }: {
  c: Conversation; users: Map<string, PublicUser>; meId: string; state: string; folded: boolean;
  onMenu: (m: { id: string; anchor: HTMLElement }) => void;
  /** Its menu is open: the arrow stays shown and points up. */
  menuOpen: boolean;
  /** The other person's presence in a one-to-one (drawn by the tile; here so a change redraws the row). */
  presence: string;
  /** The time format (the row's time is drawn again when it changes). */
  clock: string;
}) {
    const title = convTitle(c, users, meId);
    const last = c.lastMessage;
    const others = c.kind === 'direct' ? c.members.filter((m) => m !== meId) : [];
    const bot = others.length === 1 && users.get(others[0])?.role === 'bot';
    const who = last ? (last.authorId === meId ? 'You' : authorOf(last, users)?.split(' ')[0] ?? '') : '';
    const preview = last ? `${c.kind === 'space' || c.members.length > 2 || last.authorId === meId ? `${who}: ` : ''}${last.body ? plainPreview(last.body, users) : 'Message deleted'}` : (c.topic ?? 'No messages yet');
    // a Space's kind: its job number or Meeting / Backstage after the name, and in words for screen readers
    const kind = kindLabel(c);
    const tag = kindTag(c);
    return (
      <RefDropRow convId={c.id} className={`sb-row-wrap${menuOpen ? ' menu-open' : ''}`}>
        <button className={`sb-row${state}${bot ? ' bot' : ''}${c.unread ? ' unread' : ''}${c.muted ? ' muted' : ''}${c.archived ? ' archived' : ''}`}
          draggable onDragStart={(e) => { e.dataTransfer.setData(CONV_DRAG, c.id); e.dataTransfer.effectAllowed = 'copy'; }}
          onClick={(e) => { if (e.ctrlKey || e.metaKey) openBeside(c.id); else openInPane(c.id); }}
          aria-current={state === ' active' ? 'true' : undefined}
          title={folded ? `${title}${kind ? ` · ${kind}` : ''}${c.mentions ? ` · ${c.mentions} for you` : c.unread ? ' · unread' : ''}\nCtrl+click or drag to lay it beside` : 'Ctrl+click or drag to lay it beside'}
          onContextMenu={(e) => { e.preventDefault(); onMenu({ id: c.id, anchor: e.currentTarget }); }}>
          <ConvTile c={c} users={users} meId={meId} />
          <span className="sb-main">
            <span className="sb-title">
              <span className="sb-name" translate="no">{title}</span>
              {c.kind === 'direct' && c.members.length === 2 && <GuestBadge user={users.get(c.members.find((m) => m !== meId) ?? '')} />}
              {tag && <span className={`tag kind-tag mono${tag.code ? ' code' : ''}`} translate={tag.code ? 'no' : undefined}>{tag.text}</span>}
              {kind && <span className="visually-hidden">{', '}{kind}</span>}
              {bot &&<span className="tag bot-tag" title="A bot, not a person: its answers are automatic">BOT</span>}
              {c.private && c.kind === 'space' && <Icon name="lock" size={12} />}
              {c.muted && <Icon name="mute" size={12} />}
            </span>
            <span className="sb-preview">{last && <span className="sb-time">{shortTime(last.createdAt)}</span>}<span translate={last?.body || (!last && c.topic) ? 'no' : undefined}>{preview}</span></span>
          </span>
          {c.mentions > 0 ? <span className="badge" aria-label={`${c.mentions} for you`}>{c.mentions}</span>
            // unread: amber in a Direct conversation (it is for you), a quiet count in a Space
            : c.unread > 0 && !c.muted ? <span className={c.kind === 'direct' ? 'badge' : 'sb-count mono'} aria-label={`${c.unread} unread`}>{c.unread > 99 ? '99+' : c.unread}</span>
              : c.pinnedAt && !folded ? <Icon name="pin" size={11} className="sb-pin" /> : null}
        </button>
        {!folded && (
          <button className="sb-more" aria-label={`Options for ${title}: lay it beside, keep on top, drawer, hush`} title="Lay it beside, keep on top, put in a drawer, hush"
            aria-haspopup="menu" aria-expanded={menuOpen} onClick={(e) => onMenu({ id: c.id, anchor: e.currentTarget })}><Icon name="chevron" size={14} /></button>
        )}
      </RefDropRow>
    );
  });

function ConvMenu({ c, anchor, drawers, onClose }: { c: Conversation; anchor: HTMLElement; drawers: string[]; onClose: () => void }) {
  const toast = useToast();
  const [naming, setNaming] = useState<string | null>(null);
  const run = (p: Promise<unknown>, ok?: string) => { onClose(); void p.then(() => ok && toast(ok)).catch((e: Error) => toast(e.message, true)); };
  const organise = (patch: { pinned?: boolean; section?: string | null }, ok: string) => run(window.dex.request('conv.organise', { convId: c.id, ...patch }), ok);
  return (
    <Popover anchor={anchor} onClose={onClose} className="menu conv-menu">
      <button role="menuitem" onClick={() => { onClose(); openBeside(c.id); }}><Icon name="beside" size={16} />Lay it beside<span className="kbd">Ctrl click</span></button>
      <button role="menuitem" onClick={() => organise({ pinned: !c.pinnedAt }, c.pinnedAt ? 'Taken off the top' : 'Kept on top')}><Icon name="pin" size={16} />{c.pinnedAt ? 'Take off the top' : 'Keep on top'}</button>
      {/* a drawer is a group of your own in the Switchboard (Clients, Bids, P-12 site): only you see it */}
      <div className="menu-label label conv-menu-drawer">Drawer<span className="menu-label-note">your own group in this list</span></div>
      {drawers.filter((x) => x !== c.section).map((x) => <button key={x} role="menuitem" onClick={() => organise({ section: x }, `Put in your drawer ${x}`)}><Icon name="drawer" size={16} />{x}</button>)}
      {naming === null
        ? <button role="menuitem" onClick={() => setNaming('')}><Icon name="plus" size={16} />New drawer…</button>
        : (
          <form className="menu-input drawer-new" onSubmit={(e) => { e.preventDefault(); if (naming.trim()) organise({ section: naming.trim() }, `Put in your drawer ${naming.trim()}`); }}>
            <div className="drawer-new-row">
              <Icon name="drawer" size={16} />
              <input className="input" autoFocus maxLength={40} placeholder="Name it: Clients, Bids…" aria-label="New drawer's name" aria-describedby="drawer-new-help" value={naming} onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setNaming(null); } }} />
              <button className="icon-btn drawer-add" disabled={!naming.trim()} aria-label="Add the drawer" title="Add (Enter)"><Icon name="check" size={16} /></button>
            </div>
            <p id="drawer-new-help" className="drawer-new-help">A drawer gathers conversations under a heading of your own in the Switchboard. Only you see it; nobody is told.</p>
          </form>
        )}
      {c.section && <button role="menuitem" onClick={() => organise({ section: null }, `Taken out of ${c.section}`)}><Icon name="x" size={16} />Take out of {c.section}</button>}
      <HushItems c={c} onDone={onClose} />
    </Popover>
  );
}

/** The Hush part of a menu: quiet a conversation for a while, or bring it back. */
export function HushItems({ c, onDone }: { c: Conversation; onDone: () => void }) {
  const toast = useToast();
  const mute = (muted: boolean, until: number | null, ok: string) => {
    onDone();
    void window.dex.request('conv.mute', { convId: c.id, muted, until: muted ? until : null }).then(() => toast(ok)).catch((e: Error) => toast(e.message, true));
  };
  return (
    <>
      <div className="menu-label label">Hush</div>
      {c.muted
        ? <button role="menuitem" onClick={() => mute(false, null, 'Unhushed')}><Icon name="bell" size={16} />Unhush{c.mutedUntil ? <span className="menu-note mono">till {hm(c.mutedUntil)}</span> : null}</button>
        : hushChoices().map((h) => (
          <button key={h.label} role="menuitem" onClick={() => mute(true, h.until, hushToast(h.until))}><Icon name="mute" size={16} />{h.label}{h.note && <span className="menu-note mono">{h.note}</span>}</button>
        ))}
      {c.kind === 'space' && c.notify !== undefined && <NotifyItems c={c} onDone={onDone} />}
    </>
  );
}

const NOTIFY_ICON: Record<NotifyLevel, 'bell' | 'at' | 'mute'> = { all: 'bell', mentions: 'at', none: 'mute' };
const NOTIFY_TOAST: Record<NotifyLevel, string> = {
  all: 'Every message here notifies you',
  mentions: 'Only @ you, replies to you and your keywords notify you here',
  none: 'Nothing here notifies you. Unread counts still show',
};

/** "Notify me": my own alert level for a group. The unread count still counts every message (docs/GROUPS.md). */
function NotifyItems({ c, onDone }: { c: Conversation; onDone: () => void }) {
  const toast = useToast();
  const level = c.notify ?? 'all';
  const choose = (v: NotifyLevel) => {
    onDone();
    if (v === level) return;
    void window.dex.request('conv.notify', { convId: c.id, level: v }).then(() => toast(NOTIFY_TOAST[v])).catch((e: Error) => toast(e.message, true));
  };
  return (
    <>
      <div className="menu-label label">Notify me<span className="menu-label-note">just for you</span></div>
      {NOTIFY_LEVELS.map((v) => (
        <button key={v} role="menuitemradio" aria-checked={level === v} onClick={() => choose(v)}>
          <Icon name={NOTIFY_ICON[v]} size={16} />{NOTIFY_WORDS[v]}{level === v && <Icon name="check" size={14} className="menu-tick" />}
        </button>
      ))}
    </>
  );
}
