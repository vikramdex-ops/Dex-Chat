// Group templates and copies (docs/GROUPS.md). A template carries a group's rules (open or closed, who posts, adds
// people, @everyone, pins and links), its links and the notes pinned in it; never messages, people or guests. The
// four built in come with the app; the owner or an admin of a group saves its own as one for the office. A copy of a
// group is the same thing done at once: rules, links, pinned notes, and its office members only when asked.
import { useEffect, useState } from 'react';
import type { Conversation, GroupTemplate } from '@dex/core';
import { JOB_ONLY } from '@dex/core';
import { Dialog, Icon, ToggleRow, confirmAction, useToast } from '../ui.tsx';
import { addConversation } from './store.ts';
import { openInPane } from './panes.ts';
import { jobCode } from './spaceKind.ts';

/** "Closed · admins post · admins @everyone": what a template sets, in a line. */
export function rulesLine(t: Pick<GroupTemplate, 'private' | 'postPolicy' | 'addPolicy' | 'mentionPolicy' | 'pinPolicy' | 'linkPolicy'>): string {
  const admins = (v: string, what: string) => (v === 'moderators' ? `admins ${what}` : null);
  return [t.private ? 'closed' : 'open', admins(t.postPolicy, 'post') ?? 'everyone posts', admins(t.addPolicy, 'add people'), admins(t.mentionPolicy, '@everyone'), admins(t.pinPolicy, 'pin')]
    .filter(Boolean).join(' · ');
}

/** The office's templates for the New Space step (none for guests: the hub sends none). */
export function useTemplates(on: boolean): [GroupTemplate[] | null, () => void] {
  const [list, setList] = useState<GroupTemplate[] | null>(null);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void window.dex.request('group.templates.list').then((l) => { if (live) setList(l); }).catch(() => { if (live) setList([]); });
    return () => { live = false; };
  }, [on, rev]);
  return [list, () => setRev((r) => r + 1)];
}

/** "Start from": a blank group or a template. */
export function TemplatePicker({ list, value, onChange, onRemoved }: { list: GroupTemplate[]; value: string | null; onChange: (t: GroupTemplate | null) => void; onRemoved: () => void }) {
  const toast = useToast();
  return (
    <div className="field">
      <span className="label" id="tpl-label">Start from</span>
      <div className="template-grid" role="group" aria-labelledby="tpl-label">
        <button type="button" className="template-card" aria-pressed={value === null} onClick={() => onChange(null)}>
          <b>Blank group</b><span className="faint">Your own rules; change them later in Group details.</span>
        </button>
        {list.map((t) => (
          <div key={t.id} className="template-card-wrap">
            <button type="button" className={`template-card${t.builtIn ? '' : ' own'}`} aria-pressed={value === t.id} onClick={() => onChange(t)}>
              <b translate={t.builtIn ? undefined : 'no'}>{t.name}</b>
              {t.description && <span className="faint" translate={t.builtIn ? undefined : 'no'}>{t.description}</span>}
              <span className="template-rules">{rulesLine(t)}</span>
              {(t.links.length > 0 || t.starter.length > 0) && <span className="template-rules">{[t.links.length ? `${t.links.length} link${t.links.length === 1 ? '' : 's'}` : null, t.starter.length ? `${t.starter.length} pinned note${t.starter.length === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ')}</span>}
            </button>
            {t.canRemove && (
              <button type="button" className="icon-btn template-x" title={`Remove the template ${t.name}`} aria-label={`Remove the template ${t.name}`}
                onClick={() => void confirmAction({ title: `Remove the template ${t.name}?`, body: 'Nobody can start a group from it any more. Groups made from it are not changed.', confirm: 'Remove', danger: true })
                  .then((ok) => { if (ok) void window.dex.request('group.templates.remove', { id: t.id }).then(() => { toast('Template removed'); if (value === t.id) onChange(null); onRemoved(); }).catch((e: Error) => toast(e.message, true)); })}>
                <Icon name="x" size={13} />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Save this group's rules, links and pinned notes as a template for the office. */
export function SaveTemplateDialog({ c, onClose }: { c: Conversation; onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(c.name ?? '');
  const [description, setDescription] = useState(c.topic ?? '');
  const [busy, setBusy] = useState(false);
  const save = () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    void window.dex.request('group.templates.save', { convId: c.id, name: name.trim(), description: description.trim() })
      .then((t) => { toast(`Saved: ${t.name} is on the New Space step for everyone in the office`); onClose(); })
      .catch((e: Error) => toast(e.message, true)).finally(() => setBusy(false));
  };
  return (
    <Dialog title="Save as a template" onClose={onClose} narrow>
      <form className="group-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>
          Everyone in the office can start a group from it. It keeps this group’s rules ({rulesLine({ private: c.private, postPolicy: c.postPolicy, addPolicy: c.addPolicy ?? 'everyone', mentionPolicy: c.mentionPolicy ?? 'everyone', pinPolicy: c.pinPolicy ?? 'everyone', linkPolicy: c.linkPolicy ?? 'moderators' })}),
          its {c.links?.length ?? 0} link{(c.links?.length ?? 0) === 1 ? '' : 's'} and the text of up to five pinned messages. Never its messages, people or guests.
        </p>
        <label className="label" htmlFor="tpl-name">Name</label>
        <input id="tpl-name" className="input" autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Piping project" />
        <label className="label" htmlFor="tpl-desc">What it is for (optional)</label>
        <input id="tpl-desc" className="input" maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} />
        <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!name.trim() || busy}>Save template</button>
        </div>
      </form>
    </Dialog>
  );
}

/** A new group like this one: rules, links and pinned notes; its people only when asked; never messages or guests. */
export function DuplicateGroupDialog({ c, onClose, onDone }: { c: Conversation; onClose: () => void; onDone?: () => void }) {
  const toast = useToast();
  const code = jobCode(c);
  const [name, setName] = useState(`${c.name ?? 'Group'} (copy)`.slice(0, 60));
  const [job, setJob] = useState(code ?? '');
  const [people, setPeople] = useState(false);
  const [busy, setBusy] = useState(false);
  const jobText = job.trim().toUpperCase();
  const jobOk = !jobText || JOB_ONLY.test(jobText);
  const make = () => {
    if (!name.trim() || !jobOk || busy) return;
    setBusy(true);
    void window.dex.request('group.duplicate', { convId: c.id, name: name.trim(), project: jobText || null, withMembers: people })
      .then((n) => { addConversation(n); openInPane(n.id); toast(`${n.name} is ready`); onDone?.(); onClose(); })
      .catch((e: Error) => toast(e.message, true)).finally(() => setBusy(false));
  };
  return (
    <Dialog title={`Duplicate ${c.name}`} onClose={onClose} narrow>
      <form className="group-form" onSubmit={(e) => { e.preventDefault(); make(); }}>
        <label className="label" htmlFor="dup-name">Name of the new group</label>
        <input id="dup-name" className="input" autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        {c.project !== undefined && <label className="label" htmlFor="dup-job">Project number</label>}
        {c.project !== undefined && <input id="dup-job" className="input mono" maxLength={10} value={job} onChange={(e) => setJob(e.target.value)} placeholder="e.g. P-12514" aria-invalid={!jobOk} />}
        {!jobOk && <span className="faint" style={{ fontSize: 12 }}>A project number is one to three letters and two to six digits, such as P-12513 or J4410.</span>}
        <ToggleRow label="Bring its people from the office too (never guests)" checked={people} onChange={setPeople} />
        <ul className="faint" style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
          <li>Copied: open or closed, who posts, adds people, @everyone, pins and links; the links bar; pinned notes.</li>
          <li>Never copied: messages, files, guests.</li>
        </ul>
        <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!name.trim() || !jobOk || busy}>Duplicate</button>
        </div>
      </form>
    </Dialog>
  );
}
