// A group's links bar (docs/GROUPS.md): up to ten named links under the header, the project folder, the drawing
// register, a Dexterity One page, the client's portal. A share path opens as a share-path card does (this PC's
// own drive letter, or Explorer); a web or dexconnect:// link opens as any link does. Guests see only the links
// marked for them. The hub decides who adds and removes (the group's linkPolicy); removing hides, never erases.
import { useState } from 'react';
import type { Conversation, GroupLink, PublicUser } from '@dex/core';
import { MAX_LINKS, linkKind } from '@dex/core/groups';
import { folderOf } from '@dex/core/sharepaths';
import { Dialog, Icon, ToggleRow, confirmAction, useToast } from '../ui.tsx';
import type { IconName } from '../ui.tsx';
import { pathView, toShareable } from './sharepaths.ts';
import { mayEditLinks } from './groupRules.ts';

const KIND_ICON: Record<GroupLink['kind'], IconName> = { web: 'globe', share: 'drawer', app: 'reference' };
const KIND_WORD: Record<GroupLink['kind'], string> = { web: 'Web page', share: 'Share path', app: 'Dexterity Connect link' };

/** Open a link as the rest of the app would: a share path through this PC's drive letters, anything else as a link. */
function useOpenLink(meId: string) {
  const toast = useToast();
  return (l: GroupLink) => {
    const fail = (e: Error) => toast(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), true);
    if (l.kind !== 'share') { void window.dex.openLink?.(l.url).catch(fail); return; }
    const v = pathView(l.url, l.createdBy, meId);
    if (v?.open && window.dex.openFolder && (v.folder || window.dex.openSharePath)) {
      void (v.folder ? window.dex.openFolder(folderOf(v.open, v.folder)) : window.dex.openSharePath!(v.open)).catch(fail);
      return;
    }
    // a phone or a browser cannot open a share: the path is copied
    void navigator.clipboard.writeText(v?.shown ?? l.url).then(() => toast('Path copied: paste it into Explorer on an office PC')).catch(fail);
  };
}

/** The bar under a group's header: shown when the group has links. */
export function GroupLinksBar({ c, me, meId, onManage }: { c: Conversation; me: PublicUser | undefined; meId: string; onManage: () => void }) {
  const open = useOpenLink(meId);
  const links = c.links ?? [];
  if (c.kind !== 'space' || !links.length) return null;
  return (
    <nav className="group-links" aria-label="Group links">
      <span className="group-links-label mono">Links</span>
      <div className="group-links-row">
        {links.map((l) => (
          <button key={l.id} type="button" className={`group-link ${l.kind}`} title={`${KIND_WORD[l.kind]}\n${l.kind === 'share' ? pathView(l.url, l.createdBy, meId)?.shown ?? l.url : l.url}`} onClick={() => open(l)}>
            <Icon name={KIND_ICON[l.kind]} size={13} /><span translate="no">{l.title}</span>
            {l.guests && me?.role !== 'guest' && <span className="group-link-guests" title="Guests in this group see this link">guests</span>}
          </button>
        ))}
      </div>
      {mayEditLinks(c, me) && <button type="button" className="icon-btn group-links-edit" title="Change the links" aria-label="Change the links" onClick={onManage}><Icon name="edit" size={14} /></button>}
    </nav>
  );
}

/** Add, change and remove a group's links. */
export function GroupLinksDialog({ c, me, meId, onClose }: { c: Conversation; me: PublicUser | undefined; meId: string; onClose: () => void }) {
  const toast = useToast();
  const open = useOpenLink(meId);
  const links = c.links ?? [];
  const editable = mayEditLinks(c, me);
  const [editing, setEditing] = useState<string | 'new' | null>(links.length ? null : 'new');
  const act = (p: Promise<unknown>, ok: string) => p.then(() => { toast(ok); return true; }).catch((e: Error) => { toast(e.message, true); return false; });
  return (
    <Dialog title="Group links" onClose={onClose}>
      <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>
        Up to {MAX_LINKS} links under the header of {c.name}: the project folder, the drawing register, a Dexterity One page, the client’s portal.
        {' '}{c.linkPolicy === 'everyone' ? 'Anyone in the group from the office changes them.' : 'The owner and admins change them.'} Guests see only the links marked for them.
      </p>
      <div className="group-links-list">
        {links.length === 0 && editing !== 'new' && <div className="empty"><Icon name="reference" size={28} /><span>No links yet.</span></div>}
        {links.map((l) => editing === l.id
          ? <LinkForm key={l.id} c={c} link={l} onDone={() => setEditing(null)} />
          : (
            <div key={l.id} className="group-link-item">
              <Icon name={KIND_ICON[l.kind]} size={16} />
              <button type="button" className="group-link-main" onClick={() => open(l)} title="Open">
                <b translate="no">{l.title}</b>
                <span className="faint mono" translate="no">{l.kind === 'share' ? pathView(l.url, l.createdBy, meId)?.shown ?? l.url : l.url}</span>
              </button>
              {l.guests && <span className="chip">Guests see it</span>}
              {editable && <button type="button" className="icon-btn" title={`Change ${l.title}`} aria-label={`Change ${l.title}`} onClick={() => setEditing(l.id)}><Icon name="edit" size={14} /></button>}
              {editable && <button type="button" className="icon-btn" title={`Remove ${l.title}`} aria-label={`Remove ${l.title}`}
                onClick={() => void confirmAction({ title: `Remove ${l.title}?`, body: 'It leaves the links bar for everyone. It is kept on the hub, not erased.', confirm: 'Remove', danger: true })
                  .then((ok) => { if (ok) void act(window.dex.request('group.links.remove', { convId: c.id, linkId: l.id }), 'Link removed'); })}><Icon name="x" size={14} /></button>}
            </div>
          ))}
        {editing === 'new' && <LinkForm c={c} onDone={() => setEditing(null)} />}
      </div>
      <div className="dialog-actions" style={{ justifyContent: 'space-between' }}>
        {editable && editing === null && links.length < MAX_LINKS ? <button className="btn" onClick={() => setEditing('new')}><Icon name="plus" size={15} />Add a link</button> : <span />}
        <button className="btn ghost" onClick={onClose}>Close</button>
      </div>
    </Dialog>
  );
}

function LinkForm({ c, link, onDone }: { c: Conversation; link?: GroupLink; onDone: () => void }) {
  const toast = useToast();
  const [title, setTitle] = useState(link?.title ?? '');
  const [url, setUrl] = useState(link ? link.url : '');
  const [guests, setGuests] = useState(link?.guests ?? false);
  const [busy, setBusy] = useState(false);
  // this PC's mapped letter (Q:\…) is kept as the share's own path (\\server\share\…), the same for every reader
  const wire = toShareable(url.trim());
  const kind = linkKind(wire);
  const ok = !!title.trim() && !!kind;
  const save = () => {
    if (!ok || busy) return;
    setBusy(true);
    const req = link
      ? window.dex.request('group.links.update', { convId: c.id, linkId: link.id, title: title.trim(), url: wire, guests })
      : window.dex.request('group.links.add', { convId: c.id, title: title.trim(), url: wire, guests });
    void req.then(() => { toast(link ? 'Link changed' : 'Link added'); onDone(); }).catch((e: Error) => toast(e.message, true)).finally(() => setBusy(false));
  };
  return (
    <form className="group-link-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <label className="label" htmlFor={`gl-title-${link?.id ?? 'new'}`}>Name</label>
      <input id={`gl-title-${link?.id ?? 'new'}`} className="input" autoFocus maxLength={60} placeholder="e.g. Drawing register" value={title} onChange={(e) => setTitle(e.target.value)} />
      <label className="label" htmlFor={`gl-url-${link?.id ?? 'new'}`}>Where</label>
      <input id={`gl-url-${link?.id ?? 'new'}`} className="input mono" maxLength={1000} placeholder="\\server\share\folder, or https://…" aria-invalid={!!url.trim() && !kind} value={url} onChange={(e) => setUrl(e.target.value)} />
      <span className="faint" style={{ fontSize: 12 }}>{!url.trim() ? 'A share path opens in Explorer or its own program on each PC; a web page opens in the browser.'
        : kind ? `${KIND_WORD[kind]}${kind === 'share' && wire !== url.trim() ? `, kept as ${wire}` : ''}` : 'Not a link: a web address (https://…), a share path (\\\\server\\share\\…) or a dexconnect:// link.'}</span>
      <ToggleRow label="Guests in this group see it" checked={guests} onChange={setGuests} />
      <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn ghost sm" onClick={onDone}>Cancel</button>
        <button className="btn primary sm" disabled={!ok || busy}>{link ? 'Save' : 'Add link'}</button>
      </div>
    </form>
  );
}
