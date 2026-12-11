// Deleted groups: a group its owner or an administrator deleted is hidden for everyone, and nothing
// in it is erased. The people from the office who were in it (and administrators, for every group)
// find it here, open it to read its messages and files, and its owner or an administrator restores
// it. The hub decides who sees what (apps/hub/src/messaging.ts, conv.deleted.*): guests and clients
// get nothing.
import { useCallback, useEffect, useState } from 'react';
import type { DeletedGroup, FileInfo, Message, PublicUser } from '@dex/core';
import { Dialog, Icon, confirmAction, useToast } from '../ui.tsx';
import { Lightbox, MessageFiles } from './files.tsx';

const day = (t: number) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const stamp = (t: number) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** How many deleted groups the viewer may open (0 on a hub from before this, and for guests). */
export function useDeletedCount(rev: unknown): number {
  const [n, setN] = useState(0);
  useEffect(() => { void window.dex.request('conv.deleted.list').then((l) => setN(l.length)).catch(() => setN(0)); }, [rev]);
  return n;
}

function notice(m: Message, who: (id: string) => string): string {
  const a = who(m.authorId);
  const s = m.system!;
  const list = s.users.map(who).join(', ');
  switch (s.kind) {
    case 'deleted': return `${a} deleted this group: it is hidden for everyone, and nothing was erased`;
    case 'undeleted': return `${a} restored this group after it was deleted`;
    case 'joined': return `${a} joined`;
    case 'left': return `${a} left`;
    case 'added': return s.why === 'joinApproved' ? `${a} let ${list} in: they asked to join` : `${a} added ${list}`;
    case 'declined': return `${a} declined ${list}’s request to join`;
    case 'removed': return s.why === 'guestExpired' ? `${s.name ?? list}’s guest access ended: its time was up` : s.why === 'guestEnded' ? `${a} ended ${s.name ?? list}’s guest access` : `${a} removed ${list}`;
    case 'archived': return `${a} archived this group`;
    case 'restored': return `${a} restored this group`;
    case 'renamed': return `${a} renamed the group to “${s.name ?? ''}”`;
    default: return `${a} changed the group`;
  }
}

function Reader({ g, users, onClose }: { g: DeletedGroup; users: Map<string, PublicUser>; onClose: () => void }) {
  const toast = useToast();
  const who = (id: string) => users.get(id)?.displayName ?? 'Someone who has left';
  const [msgs, setMsgs] = useState<Message[] | null>(null);
  const [more, setMore] = useState(false);
  const [replies, setReplies] = useState<Record<string, Message[]>>({});
  const [files, setFiles] = useState<FileInfo[] | null>(null);
  const [view, setView] = useState<{ file: FileInfo; all: FileInfo[] } | null>(null);
  const load = useCallback((before?: string) => window.dex.request('conv.deleted.messages', { convId: g.id, before, limit: 100 })
    .then((r) => { setMsgs((cur) => (before && cur ? [...r.messages, ...cur] : r.messages)); setMore(r.hasMore); })
    .catch((e: Error) => { toast(e.message, true); setMsgs((cur) => cur ?? []); }), [g.id, toast]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void window.dex.request('conv.deleted.files', { convId: g.id }).then(setFiles).catch(() => setFiles([])); }, [g.id]);
  const openReplies = (id: string) => void window.dex.request('conv.deleted.messages', { convId: g.id, parentId: id, limit: 200 })
    .then((r) => setReplies((cur) => ({ ...cur, [id]: r.messages }))).catch((e: Error) => toast(e.message, true));
  const onView = (file: FileInfo, all: FileInfo[]) => setView({ file, all });

  const line = (m: Message) => (m.system
    ? <li key={m.id} className="dg-notice faint">{notice(m, who)} · {stamp(m.createdAt)}</li>
    : (
      <li key={m.id} className="dg-msg">
        <div className="dg-by"><strong>{who(m.authorId)}</strong> <span className="faint">{stamp(m.createdAt)}</span></div>
        {m.deleted ? <div className="faint">This message was removed.</div> : <div className="dg-body">{m.body}</div>}
        <MessageFiles files={m.files} onView={onView} />
        {m.replyCount > 0 && !replies[m.id] && <button className="link" onClick={() => openReplies(m.id)}>{m.replyCount} {m.replyCount === 1 ? 'reply' : 'replies'} in its side-track</button>}
        {replies[m.id] && <ul className="dg-list dg-replies" aria-label="Side-track">{replies[m.id].map(line)}</ul>}
      </li>
    ));

  return (
    <Dialog title={`${g.name ?? 'Group'} (deleted)`} onClose={onClose}>
      <div className="dialog-cols dg-reader">
        <p className="faint dg-note" role="note">Read-only. This group was deleted by {g.deletedBy ? who(g.deletedBy) : 'someone'} on {day(g.deletedAt)}. Its messages and files are all here; nobody can post in it until it is restored.</p>
        <section aria-label="Messages">
        <div className="label">Messages</div>
        {(msgs === null ? <div className="tl-more"><span className="spinner" /></div> : (
          <>
            {more && msgs.length > 0 && <button className="link" onClick={() => void load(msgs[0].id)}>Earlier messages</button>}
            {msgs.length === 0 ? <p className="faint">No messages.</p> : <ul className="dg-list" aria-label="Messages">{msgs.map(line)}</ul>}
          </>
        ))}
        </section>
        <section aria-label="Files">
        <div className="label">Files shared in it</div>
        {(files === null ? <div className="tl-more"><span className="spinner" /></div>
          : files.length === 0 ? <p className="faint">No files were shared in this group.</p> : <div className="dg-files"><MessageFiles files={files} onView={onView} /></div>)}
        </section>
      </div>
      {view && <Lightbox file={view.file} all={view.all} onClose={() => setView(null)} />}
    </Dialog>
  );
}

export function DeletedGroupsDialog({ users, isAdmin, onClose }: { users: Map<string, PublicUser>; isAdmin: boolean; onClose: () => void }) {
  const toast = useToast();
  const [list, setList] = useState<DeletedGroup[] | null>(null);
  const [open, setOpen] = useState<DeletedGroup | null>(null);
  const load = useCallback(() => window.dex.request('conv.deleted.list').then(setList).catch((e: Error) => { toast(e.message, true); setList([]); }), [toast]);
  useEffect(() => { void load(); }, [load]);
  const who = (id: string | null) => (id && users.get(id)?.displayName) || 'Someone who has left';
  const restore = (g: DeletedGroup) => void confirmAction({
    title: `Restore ${g.name}?`,
    body: 'It comes back as it was for everyone who was in it, with every message and file, and people can post in it again.',
    confirm: 'Restore this group',
  }).then((ok) => { if (ok) void window.dex.request('conv.restore', { convId: g.id }).then(() => { toast(`${g.name} is restored`); void load(); }).catch((e: Error) => toast(e.message, true)); });

  if (open) return <Reader g={open} users={users} onClose={() => setOpen(null)} />;
  return (
    <Dialog title="Deleted groups" onClose={onClose}>
      <div className="dg">
        <p className="faint">{isAdmin
          ? 'Every group that was deleted in this office. A deleted group is hidden for everyone and nothing in it is erased. You can restore any of them, and open the ones you were in.'
          : 'Groups you were in that were deleted. A deleted group is hidden for everyone and nothing in it is erased: open one to read it. Its owner or an administrator can restore it.'}
          {' '}An archived group is different: it stays in your list, read-only.</p>
        {list === null ? <div className="tl-more"><span className="spinner" /></div> : list.length === 0 ? <p className="muted">No deleted groups.</p> : (
          <ul className="dg-list" aria-label="Deleted groups">
            {list.map((g) => (
              <li key={g.id} className="dg-row">
                <div className="dg-what">
                  <div><strong>{g.name}</strong>{g.project && <>{' '}<span className="code" translate="no">{g.project}</span></>}</div>
                  <div className="faint">Deleted by {who(g.deletedBy)} on {day(g.deletedAt)} · {g.messages} {g.messages === 1 ? 'message' : 'messages'} · {g.members.length} {g.members.length === 1 ? 'person' : 'people'}</div>
                </div>
                <div className="row-actions">
                  {g.canOpen === false
                    ? <span className="faint" title="Its messages and files open for the people who were in it when it was deleted. You can restore it for them.">You were not in it</span>
                    : <button className="btn sm" aria-label={`Open ${g.name}`} onClick={() => setOpen(g)}><Icon name="archive" size={15} />Open</button>}
                  {g.canRestore && <button className="btn sm" aria-label={`Restore ${g.name}`} onClick={() => restore(g)}>Restore</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
