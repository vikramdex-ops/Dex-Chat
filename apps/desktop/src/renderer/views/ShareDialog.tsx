// "Share to Dexterity Connect": other office tools (Project Opener, Sleuth, Datum, Dexterity
// Sheets, Slate, Hopper) open dexconnect://share?text=…&file=…&to=… and the person picks where
// it goes and confirms. Nothing is sent without that confirmation. Explorer's Send to opens
// dexconnect://share?path=… (docs/SEND-TO.md): a share path is sent as a path, a local file is
// attached unless the person picks its path, and a folder is never uploaded.
import { useEffect, useMemo, useState } from 'react';
import type { Conversation, PublicUser, Session } from '@dex/core';
import type { ShareRequest } from '@dex/core/share';
import { SEND_TO_LIMIT, parentFolder, pathLine } from '@dex/core/share';
import { toUnc } from '@dex/core/sharepaths';
import { myDrives } from '../chat/sharepaths.ts';
import { Dialog, Icon, useToast } from '../ui.tsx';
import { addConversation, sendMessage, useChat } from '../chat/store.ts';
import { ConvTile, convTitle } from '../chat/Switchboard.tsx';
import { kindLabel } from '../chat/spaceKind.ts';
import { formatSize } from '../chat/files.tsx';

// the link is read in @dex/core (share.ts), where it is tested
export { parseShare } from '@dex/core/share';
export type { ShareRequest } from '@dex/core/share';

/** One item sent from Explorer. */
interface Sent { path: string; name: string; size: number; kind: 'file' | 'folder' | 'missing'; network: boolean; attach: boolean }

async function look(p: string): Promise<Sent> {
  const info = await window.dex.statFile?.(p).catch(() => null);
  const network = p.startsWith('\\\\') || !!toUnc(p, myDrives().drives);
  const kind = !info ? 'missing' : info.isFile ? 'file' : 'folder';
  return { path: p, name: info?.name ?? p.split(/[\\/]/).filter(Boolean).pop() ?? p, size: info?.size ?? 0, kind, network, attach: kind === 'file' && !network };
}

export function ShareDialog({ req, session, onDone }: { req: ShareRequest; session: Session; onDone: (convId: string | null) => void }) {
  const toast = useToast();
  const conversations = useChat((s) => s.conversations);
  const users = useMemo(() => new Map(session.users.map((u) => [u.id, u] as const)), [session.users]);
  const [q, setQ] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const [person, setPerson] = useState<PublicUser | null>(null);
  const [text, setText] = useState(req.text);
  const [files, setFiles] = useState<Array<{ path: string; name: string; size: number; ok: boolean }>>([]);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<Sent[]>([]);
  const [folderInstead, setFolderInstead] = useState(false);
  const meId = session.me.id;
  const tooMany = req.paths.length > SEND_TO_LIMIT && !folderInstead;

  useEffect(() => {
    if (!req.paths.length || tooMany) { setSent([]); return; }
    const paths = folderInstead ? [parentFolder(req.paths[0])] : req.paths;
    void Promise.all(paths.map(look)).then(setSent);
  }, [req.paths, tooMany, folderInstead]);

  useEffect(() => {
    void Promise.all(req.files.map(async (p) => {
      const info = await window.dex.statFile?.(p).catch(() => null);
      return { path: p, name: info?.name ?? p.split(/[\\/]/).pop() ?? p, size: info?.size ?? 0, ok: !!info?.isFile };
    })).then(setFiles);
  }, [req.files]);

  // preselect who it is for
  useEffect(() => {
    if (!req.to) return;
    const to = req.to.trim().toLowerCase();
    if (to.startsWith('space:')) {
      const name = to.slice(6);
      const c = [...conversations.values()].find((x) => x.kind === 'space' && x.joined && x.name?.toLowerCase() === name);
      if (c) setTarget(c.id);
      return;
    }
    const u = session.users.find((x) => x.role !== 'bot' && (x.account.toLowerCase() === to || x.account.toLowerCase().endsWith(`\\${to}`)));
    if (u && u.id !== meId) setPerson(u);
  }, [req.to, conversations, session.users, meId]);

  const list = [...conversations.values()].filter((c) => c.joined)
    .map((c) => ({ c, title: convTitle(c, users, meId) }))
    .filter((x) => !q || x.title.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (b.c.lastMessage?.createdAt ?? b.c.createdAt) - (a.c.lastMessage?.createdAt ?? a.c.createdAt))
    .slice(0, 30);
  const people = q ? session.users.filter((u) => u.role !== 'bot' && u.id !== meId && u.displayName.toLowerCase().includes(q.toLowerCase())).slice(0, 5) : [];
  // the hub takes no files from a guest: the words can still be shared
  const guest = session.me.role === 'guest';
  const usable = guest ? [] : [...files.filter((f) => f.ok), ...sent.filter((s) => s.kind === 'file' && s.attach)];
  const pathLines = sent.filter((s) => s.kind !== 'missing' && !s.attach).map((s) => pathLine(s.path));
  const body = [text.trim(), ...pathLines].filter(Boolean).join('\n');
  const setAttach = (path: string, attach: boolean) => setSent((list) => list.map((s) => (s.path === path ? { ...s, attach } : s)));

  const share = async () => {
    setBusy(true);
    try {
      let convId = target;
      if (!convId && person) {
        const c: Conversation = await window.dex.request('conv.create', { kind: 'direct', members: [person.id] });
        addConversation(c);
        convId = c.id;
      }
      if (!convId) return;
      const infos = [];
      for (const f of usable) infos.push(await window.dex.uploadFile!(`share-${Date.now().toString(36)}`, { path: f.path, name: f.name, convId }));
      // a drive-letter path becomes its UNC form as it is sent, so each reader sees their own letter
      await sendMessage(convId, body, null, infos);
      toast('Shared');
      onDone(convId);
    } catch (e) { toast((e as Error).message, true); setBusy(false); }
  };

  const chosen = target ? conversations.get(target) : null;
  return (
    <Dialog title="Share to Dexterity Connect" onClose={() => onDone(null)}>
      {req.from && <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>From {req.from}. Check what is being shared before you send it.</p>}
      {files.length > 0 && (
        <div className="share-files">
          {files.map((f) => (
            <div key={f.path} className={`file-card${f.ok ? '' : ' missing'}`}>
              <span className="file-ico"><Icon name={f.ok ? 'paperclip' : 'warning'} size={18} /></span>
              <span className="sb-main"><span className="sb-name">{f.name}</span><span className="sb-preview mono">{f.ok ? `${formatSize(f.size)} · ${f.path}` : `Not found: ${f.path}`}</span></span>
            </div>
          ))}
        </div>
      )}
      {tooMany && (
        <div className="share-files">
          <p className="faint" style={{ margin: 0 }}>{req.paths.length} items is too many for one message ({SEND_TO_LIMIT} at most). Send the folder’s path instead, or pick fewer in Explorer.</p>
          <button className="btn sm" onClick={() => setFolderInstead(true)}><Icon name="drawer" size={15} />Send the folder’s path instead</button>
        </div>
      )}
      {sent.length > 0 && (
        <div className="share-files">
          {sent.map((s) => (
            <div key={s.path} className={`file-card${s.kind === 'missing' ? ' missing' : ''}`}>
              <span className="file-ico"><Icon name={s.kind === 'missing' ? 'warning' : s.kind === 'folder' ? 'drawer' : s.attach ? 'paperclip' : 'share-out'} size={18} /></span>
              <span className="sb-main">
                <span className="sb-name">{s.name}</span>
                <span className="sb-preview mono" title={s.path}>{s.kind === 'missing' ? `Not found: ${s.path}` : s.path}</span>
                <span className="sb-preview">{s.kind === 'missing' ? 'Not sent.'
                  : s.network ? 'Sent as a path: each reader sees it with their own drive letter.'
                  : s.kind === 'folder' ? 'Sent as a path. It is on this PC only, so others cannot open it.'
                  : s.attach ? `Attached (${formatSize(s.size)}).` : 'Sent as a path. It is on this PC only, so others cannot open it.'}</span>
              </span>
              {s.kind === 'file' && !s.network && (
                <select className="input" style={{ width: 'auto' }} aria-label={`How to send ${s.name}`} value={s.attach ? 'attach' : 'path'} onChange={(e) => setAttach(s.path, e.target.value === 'attach')}>
                  <option value="attach">Attach the file</option>
                  <option value="path">Share the path (only on this PC)</option>
                </select>
              )}
            </div>
          ))}
        </div>
      )}
      {guest && (files.length > 0 || sent.some((s) => s.kind === 'file')) && <p className="faint" style={{ margin: 0 }}>Guests cannot add files. Only your message is shared.</p>}
      <textarea className="input" rows={3} maxLength={8000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a message" />
      {chosen || person ? (
        <div className="share-to">
          <span className="label">To</span>
          {chosen ? <><ConvTile c={chosen} users={users} meId={meId} online={new Set(session.online)} size="sm" /><b>{convTitle(chosen, users, meId)}</b></> : <b>{person!.displayName}</b>}
          <button className="link" onClick={() => { setTarget(null); setPerson(null); }}>Change</button>
        </div>
      ) : (
        <>
          <input className="input" autoFocus placeholder="Search people and conversations" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="picker-list">
            {people.map((u) => (
              <button key={u.id} className="picker-row" onClick={() => setPerson(u)}>
                <span className="sb-main"><span className="sb-name">{u.displayName}</span><span className="sb-preview">{u.title ?? u.account}</span></span>
              </button>
            ))}
            {list.map(({ c, title }) => (
              <button key={c.id} className="picker-row" onClick={() => setTarget(c.id)}>
                <ConvTile c={c} users={users} meId={meId} online={new Set(session.online)} size="sm" />
                <span className="sb-main"><span className="sb-name">{title}</span><span className="sb-preview">{kindLabel(c) ?? 'Direct'}</span></span>
              </button>
            ))}
          </div>
        </>
      )}
      <div className="dialog-actions">
        <span className="faint">{usable.length === 1 ? '1 file' : usable.length ? `${usable.length} files` : ''}</span>
        <button className="btn ghost" onClick={() => onDone(null)}>Cancel</button>
        <button className="btn primary" disabled={busy || (!target && !person) || (!body && !usable.length)} onClick={() => void share()}><Icon name="send" size={15} />Share</button>
      </div>
    </Dialog>
  );
}
