// Control room ▸ Groups (docs/GROUPS.md): every group in the office, with its project number, owner, people, guests,
// last activity and whether it is archived. Facts only: an administrator who is not in a group reads none of its
// messages here. Archive or restore it (posted in the group), or ask its owner to look at it (a Desk item).
import { useEffect, useMemo, useState } from 'react';
import type { GroupDirectoryRow, PublicUser } from '@dex/core';
import { Dialog, Icon, Segmented, relativeTime, useToast } from '../ui.tsx';
import { confirmAction } from '../confirm.tsx';
import '../chat/groups.css';

type Filter = 'all' | 'quiet' | 'noOwner' | 'archived';
const DAY = 86_400_000;
const QUIET_DAYS = 60;

const quiet = (g: GroupDirectoryRow, now: number) => !g.archived && (g.lastActivity ?? g.createdAt) < now - QUIET_DAYS * DAY;

export function GroupsAdmin({ users, live }: { users: PublicUser[]; live: boolean }) {
  const toast = useToast();
  const [rows, setRows] = useState<GroupDirectoryRow[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<GroupDirectoryRow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => void window.dex.request('admin.groups.list').then(setRows).catch((e: Error) => { setRows([]); toast(e.message, true); });
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps
  const names = useMemo(() => new Map(users.map((u) => [u.id, u.displayName] as const)), [users]);
  const now = Date.now();
  const counts = useMemo(() => {
    const all = rows ?? [];
    return { quiet: all.filter((g) => quiet(g, now)).length, noOwner: all.filter((g) => g.ownerGone && !g.archived).length, archived: all.filter((g) => g.archived).length };
  }, [rows, now]);
  const shown = (rows ?? []).filter((g) => (filter === 'all' ? !g.archived : filter === 'quiet' ? quiet(g, now) : filter === 'noOwner' ? g.ownerGone && !g.archived : g.archived))
    .filter((g) => !q.trim() || `${g.name} ${g.project ?? ''} ${names.get(g.ownerId ?? '') ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()));
  const replace = (g: GroupDirectoryRow) => { setRows((r) => r && r.map((x) => (x.id === g.id ? g : x))); setOpen((o) => (o?.id === g.id ? g : o)); };

  const archive = async (g: GroupDirectoryRow, archived: boolean) => {
    if (archived && !(await confirmAction({ title: `Archive ${g.name}?`, body: 'It becomes read-only for everyone in it, and is posted in the group. Nothing is erased; you can restore it here.', confirm: 'Archive' }))) return;
    setBusy(g.id);
    void window.dex.request('admin.groups.archive', { convId: g.id, archived })
      .then((r) => { replace(r); toast(archived ? `${g.name} archived` : `${g.name} restored`); })
      .catch((e: Error) => toast(e.message, true)).finally(() => setBusy(null));
  };
  const nudge = (g: GroupDirectoryRow, note: string) => {
    setBusy(g.id);
    void window.dex.request('admin.groups.nudge', { convId: g.id, note: note.trim() || undefined })
      .then(() => toast(`Asked ${names.get(g.ownerId ?? '') ?? 'its owner'}: it is on their Desk`))
      .catch((e: Error) => toast(e.message, true)).finally(() => setBusy(null));
  };

  return (
    <div className="card" style={{ display: 'grid', gap: 12 }}>
      <div className="groups-admin-filters">
        <Segmented<Filter> label="Show groups" value={filter} onChange={setFilter} options={[
          { value: 'all', label: 'All' },
          { value: 'quiet', label: `Quiet ${QUIET_DAYS} days`, badge: counts.quiet },
          { value: 'noOwner', label: 'No owner', badge: counts.noOwner },
          { value: 'archived', label: 'Archived', badge: counts.archived },
        ]} />
        <input className="input" style={{ width: 220 }} placeholder="Search name, number or owner" aria-label="Search groups" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn ghost sm" onClick={load} title="Read the list again"><Icon name="refresh" size={14} />Refresh</button>
      </div>
      <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>Facts about each group, never its messages: you read a group only by being in it.</p>
      {rows === null && <div className="tl-more"><span className="spinner" /></div>}
      {rows !== null && shown.length === 0 && <div className="empty"><Icon name="grid" size={28} /><span>{filter === 'quiet' ? 'No group has gone quiet.' : filter === 'noOwner' ? 'Every group has an owner.' : filter === 'archived' ? 'No archived groups.' : 'No groups.'}</span></div>}
      {shown.length > 0 && (
        <div className="groups-admin-wrap">
          <table className="groups-admin-table">
            <thead><tr><th>Group</th><th>Project</th><th>Owner</th><th style={{ textAlign: 'right' }}>People</th><th style={{ textAlign: 'right' }}>Guests</th><th>Last message</th><th /></tr></thead>
            <tbody>
              {shown.map((g) => (
                <tr key={g.id} className={g.archived ? 'archived' : undefined}>
                  <td><button className="link" onClick={() => setOpen(g)}>{g.private && <Icon name="lock" size={12} />} <span translate="no">{g.name}</span></button>{g.archived && <span className="chip" style={{ marginLeft: 6 }}>Archived</span>}</td>
                  <td className="mono" translate="no">{g.project ?? '—'}</td>
                  <td>{g.ownerGone ? <span className="chip warn">No owner</span> : names.get(g.ownerId ?? '') ?? '—'}</td>
                  <td className="num">{g.members}</td>
                  <td className="num">{g.guests || '—'}</td>
                  <td className="faint">{g.lastActivity ? relativeTime(g.lastActivity) : 'Never'}</td>
                  <td><div className="acts">
                    <button className="btn ghost sm" onClick={() => setOpen(g)}>Details</button>
                    <button className="btn ghost sm" disabled={!live || busy === g.id} onClick={() => void archive(g, !g.archived)}>{g.archived ? 'Restore' : 'Archive'}</button>
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <GroupFacts g={open} names={names} live={live} busy={busy === open.id} onClose={() => setOpen(null)} onArchive={(a) => void archive(open, a)} onNudge={(n) => nudge(open, n)} />}
    </div>
  );
}

function GroupFacts({ g, names, live, busy, onClose, onArchive, onNudge }: {
  g: GroupDirectoryRow; names: Map<string, string>; live: boolean; busy: boolean; onClose: () => void; onArchive: (archived: boolean) => void; onNudge: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  const owner = g.ownerId ? names.get(g.ownerId) : null;
  const date = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <Dialog title={g.name} onClose={onClose}>
      <dl className="dialog-cols" style={{ margin: 0 }}>
        <dt className="label">Project number</dt><dd className="mono" translate="no">{g.project ?? 'None'}</dd>
        <dt className="label">What it is for</dt><dd translate="no">{g.topic ?? '—'}</dd>
        <dt className="label">Who can join</dt><dd>{g.private ? (g.findable ? 'Closed; people can find it by name and ask' : 'Closed; hidden') : 'Open to the office'}</dd>
        <dt className="label">Owner</dt><dd>{g.ownerGone ? 'No owner at the office' : owner ?? '—'}</dd>
        <dt className="label">People</dt><dd>{g.members}{g.guests ? `, of whom ${g.guests} ${g.guests === 1 ? 'guest' : 'guests'}` : ''}</dd>
        <dt className="label">Started</dt><dd>{date(g.createdAt)}</dd>
        <dt className="label">Last message</dt><dd>{g.lastActivity ? `${date(g.lastActivity)} (${relativeTime(g.lastActivity)})` : 'Never'}</dd>
        <dt className="label">State</dt><dd>{g.archived ? 'Archived: read-only' : 'Active'}</dd>
      </dl>
      {!g.archived && !g.ownerGone && (
        <form className="group-link-form" onSubmit={(e) => { e.preventDefault(); onNudge(note); }}>
          <label className="label" htmlFor="ga-note">Ask {owner ?? 'its owner'} to look at it</label>
          <input id="ga-note" className="input" maxLength={200} placeholder="e.g. Is this project finished? Archive it if so." value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="row-actions" style={{ justifyContent: 'flex-end' }}><button className="btn sm" disabled={!live || busy}><Icon name="desk" size={14} />Put it on their Desk</button></div>
        </form>
      )}
      {g.ownerGone && !g.archived && <p className="faint" style={{ fontSize: 12.5 }}>Nobody owns it at the office. Make someone its owner from inside the group (Group details), or archive it.</p>}
      <div className="dialog-actions" style={{ justifyContent: 'space-between' }}>
        <button className="btn ghost" disabled={!live || busy} onClick={() => onArchive(!g.archived)}>{g.archived ? 'Restore' : 'Archive…'}</button>
        <div className="row-actions">
          {g.joined && <button className="btn" onClick={() => { window.dispatchEvent(new CustomEvent('dex-open', { detail: g.id })); onClose(); }}><Icon name="open" size={15} />Open it</button>}
          <button className="btn primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </Dialog>
  );
}
