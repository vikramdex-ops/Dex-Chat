// A meeting's public face, for its hosts (Dexterity Meet): its page on the office's meeting site
// (https://dexterity-meet.pages.dev/482-913-207, or a name the host gives it such as
// …/p12-design-review), whether guests can join from a browser, the passcode (in the link's
// #fragment, renewable: the old link stops), whether the page shows the title before the passcode,
// and the lobby. Guests open the page, wait in the lobby and are let in by a host. The same block
// writes invitations: as text to paste into an email, or as an .ics file any calendar opens (one
// VEVENT with a UID that stays the same, so a new copy updates the old one).
import { useEffect, useRef, useState } from 'react';
import { formatMeetingId, meetingLink, normalizeSlug } from '@dex/core';
import type { CalEvent, LobbyRule, MeetPublicView, MeetingInfo, Ops, PublicUser } from '@dex/core';
import { LOBBY_RULES } from './lobby.ts';
import { buildIcs, invitationText } from '@dex/core/ics';
import { buildEml, invitationEmail, mailtoLink } from '@dex/core/eml';
import type { Invitation } from '@dex/core/ics';
import { Icon, Toggle, useToast } from '../ui.tsx';
import { confirmAction } from '../confirm.tsx';
import { Glyph } from '../rooms/parts.tsx';
import './page.css';

/** "Wednesday 18 November 2026, 10:00 – 11:00 (Asia/Kolkata)": what an invitation says about when. */
export function whenText(startAt: number, endAt: number, zone?: string | null): string {
  const tz = zone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const day = new Date(startAt).toLocaleDateString('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const t = (x: number) => new Date(x).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
  return `${day}, ${t(startAt)} – ${t(endAt)} (${tz})`;
}

/** One UID per meeting: the invitation, the meeting page's "Add to calendar" and a later copy all update the same entry. */
export const invitationUid = (meetingId: string) => `meeting-${meetingId}@dexconnect`;

export function invitationFor(m: MeetingInfo, page: MeetPublicView | null, opts: { title: string; startAt: number; endAt: number; description?: string | null; organizer: PublicUser | null; office: string; eventId?: string | null; location?: string | null }): Invitation {
  return {
    uid: invitationUid(m.id),
    title: opts.title || m.title || `Meeting ${formatMeetingId(m.id)}`,
    startAt: opts.startAt, endAt: opts.endAt,
    organizer: { name: opts.organizer?.displayName ?? 'Dexterity Connect', email: opts.organizer?.profile?.email ?? null, id: m.hostId },
    office: opts.office, meetingId: m.id,
    guestUrl: page?.guestUrl ?? null, pageUrl: page?.guestUrl ? page.url : null, passcode: page?.guestUrl ? page.passcode : null,
    appLink: meetingLink(m.id), description: opts.description ?? null, location: opts.location ?? null,
  };
}

/** Save text as a file on this PC (the .ics invitation, a report's CSV). */
export function saveText(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Send by email: the invitation as a draft in the PC's mail program (an .eml with the text, a
 * formatted version and the .ics attached); where that cannot open (phones, no mail program), a
 * plain email through mailto: without the attachment, and the toast says so.
 */
export async function emailDraft(m: { subject: string; text: string; html: string; to?: Array<{ name?: string; email: string }>; ics?: string | null; file: string }, toast: (t: string, bad?: boolean) => void): Promise<void> {
  const to = m.to ?? [];
  if (window.dex.openMailDraft) {
    try {
      const eml = buildEml({ to, subject: m.subject, text: m.text, html: m.html, attachments: m.ics ? [{ name: `${m.file}.ics`, type: 'text/calendar; method=PUBLISH; charset=UTF-8', data: m.ics }] : [] });
      await window.dex.openMailDraft(m.file, eml);
      toast(m.ics ? 'Email draft opened in your mail program, with the calendar invitation attached' : 'Email draft opened in your mail program');
      return;
    } catch (e) { toast(`${(e as Error).message} A plain email opens instead, without the calendar file.`, true); }
  }
  const url = mailtoLink(to.map((r) => r.email), m.subject, m.text);
  if (window.dex.openMailto) await window.dex.openMailto(url).catch((e: Error) => toast(e.message, true));
  else window.location.href = url;
}

/** Copy for a click: says so when it worked, and why not when the clipboard refused (a copy that silently did nothing was the old way). */
export function copyText(text: string, done: string, toast: (t: string, bad?: boolean) => void): void {
  void navigator.clipboard.writeText(text).then(() => toast(done)).catch((e: Error) => toast(`Nothing was copied: ${e.message}`, true));
}

const safeFile = (s: string) => s.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Meeting';


/** The meeting's name on the site: typed, checked as you type (taken, kept, look-alike letters), saved on Enter or Save. */
export function SlugField({ meetingId, value, site, onSave, compact }: { meetingId: string | null; value: string | null; site: string | null; onSave: (slug: string | null) => void | Promise<void>; compact?: boolean }) {
  const [text, setText] = useState(value ?? '');
  const [check, setCheck] = useState<{ slug: string; ok: boolean; problem: string | null } | null>(null);
  // what this field last handed to onSave (a new meeting keeps a free name as soon as it is checked)
  const sent = useRef<string | null | undefined>(undefined);
  const emit = (s: string | null) => { sent.current = s; return onSave(s); };
  // A new value from outside (saved, or a suggestion taken) fills the field. The field's own answer
  // coming back (a name found taken, so nothing is kept yet) leaves what is typed as typed.
  useEffect(() => {
    if (sent.current !== undefined && (value ?? null) === sent.current) return;
    sent.current = undefined;
    setText((t) => (normalizeSlug(t) === (value ?? '') ? t : value ?? ''));
  }, [value]);
  const slug = normalizeSlug(text);
  useEffect(() => {
    // an existing meeting checks only a name that differs from its own; a new one checks whatever is
    // in the field (a suggestion taken too), and keeps it only if it is free
    if (!slug || (meetingId && slug === value)) { setCheck(null); return; }
    if (check?.slug === slug) return;
    setCheck(null);
    let alive = true;
    const t = setTimeout(() => {
      void window.dex.request('meet.slug.check', { slug, ...(meetingId ? { id: meetingId } : {}) }).then((c) => {
        if (!alive) return;
        setCheck({ ...c, slug });
        if (!meetingId) void emit(c.ok ? c.slug : null);
      }).catch((e: Error) => { if (alive) setCheck({ slug, ok: false, problem: `The name could not be checked: ${e.message}` }); });
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [slug, value, meetingId]); // eslint-disable-line react-hooks/exhaustive-deps
  const type = (v: string) => {
    setText(v);
    // a new meeting's name cleared: the page goes back to the meeting ID
    if (!meetingId && !normalizeSlug(v) && value) void emit(null);
  };
  const dirty = slug !== (value ?? '');
  const save = () => { if (dirty && (!slug || check?.ok)) void onSave(slug || null); };
  return (
    <div className={`slug-field${compact ? ' compact' : ''}`}>
      <div className="slug-row">
        <span className="mono slug-base" title={site ?? undefined}>{site ? `${site.replace(/^https?:\/\//, '')}/` : '…/'}</span>
        <input className="input mono" aria-label="The meeting's name on the meeting site" placeholder={meetingId ? formatMeetingId(meetingId) : 'p12-design-review'} maxLength={48} value={text}
          onChange={(e) => type(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }} />
        {meetingId && <button className="btn sm" disabled={!dirty || (!!slug && !check?.ok)} onClick={save}>Save name</button>}
      </div>
      <span className={`slug-note${check && !check.ok ? ' bad' : ''}`} role="status">
        {!slug ? 'No name: the page is at the meeting ID.' : !dirty && meetingId ? 'Guests can type this name or click the link.' : check?.slug !== slug ? 'Checking…' : !check.ok ? check.problem : `Free: …/${slug}`}
      </span>
    </div>
  );
}

/** Turn the browser link on or off, renew it, name the page, show its title or not. `onChange` hears about the new state. */
export function GuestLinkControls({ meetingId, compact, onChange }: { meetingId: string; compact?: boolean; onChange?: (v: MeetPublicView) => void }) {
  const toast = useToast();
  const [v, setV] = useState<MeetPublicView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const changed = useRef(onChange);
  changed.current = onChange;
  useEffect(() => {
    let alive = true;
    void window.dex.request('meet.public.get', { id: meetingId }).then((x) => { if (alive) { setV(x); changed.current?.(x); } }).catch((e: Error) => { if (alive) setProblem(e.message); });
    return () => { alive = false; };
  }, [meetingId]);
  const change = (patch: Omit<Ops['meet.public.set']['req'], 'id'>, done?: string) => window.dex.request('meet.public.set', { id: meetingId, ...patch })
    .then((x) => { setV(x); changed.current?.(x); if (done) toast(done); })
    .catch((e: Error) => { toast(e.message, true); });
  if (problem) return <p className="faint guest-problem">{problem}</p>;
  if (!v) return <div className="tl-more"><span className="spinner" /></div>;
  return (
    <div className={`guest-link${compact ? ' compact' : ''}`}>
      <div className="guest-row">
        <div className="txt">
          <div>Guests can join from a browser</div>
          <div className="faint">No app needed. They open the meeting's page and wait in the lobby until a host lets them in.</div>
        </div>
        <Toggle label="Guests can join from a browser" checked={v.enabled} onChange={(on) => void change({ enabled: on })} />
      </div>
      {v.problem && <p className="guest-problem"><Icon name="warning" size={14} />{v.problem}</p>}
      {v.enabled && v.passcode && (
        <table className="guest-cells">
          <colgroup><col className="c-label" /><col /><col className="c-act" /></colgroup>
          <tbody>
            {v.guestUrl && (
              <tr><th className="label">Link</th><td className="mono guest-url" title={v.guestUrl}>{v.guestUrl}</td>
                <td><button className="tb-link" onClick={() => copyText(v.guestUrl!, 'Meeting link copied, with the passcode', toast)}><Glyph name="copy" size={13} />Copy</button></td></tr>
            )}
            <tr><th className="label">Passcode</th><td className="mono guest-pass">{v.passcode}</td>
              <td><button className="tb-link" onClick={() => void confirmAction({ title: 'Give the meeting link a new passcode?', body: 'The link people have now stops working. Send the new one to the guests who still need it.', confirm: 'Renew the link' }).then((ok) => { if (ok) void change({ regenerate: true }, 'New passcode: the old link no longer works'); })}><Icon name="refresh" size={13} />Renew</button></td></tr>
            <tr><th className="label">Name</th><td colSpan={2}><SlugField meetingId={meetingId} value={v.slug} site={v.site} compact onSave={(slug) => change({ slug }, slug ? `The page is now …/${slug}` : 'The page is at the meeting ID again')} /></td></tr>
            <tr><th className="label">Page</th><td colSpan={2}>
              <label className="guest-check"><input type="checkbox" checked={v.showTitle} onChange={(e) => void change({ showTitle: e.target.checked })} />Show the title on the invitation page</label>
              <span className="faint guest-hint">{v.showTitle ? 'Anyone with the address sees the title and your first name before the passcode.' : 'Before the passcode, the page shows only the date, the time and the office.'}</span>
            </td></tr>
            {!compact && (
              <tr><th className="label">Afterwards</th><td colSpan={2}><FollowUp value={v.followUp} onSave={(followUp) => change({ followUp }, followUp ? 'Guests see your note when they leave' : 'Note removed')} /></td></tr>
            )}
            {!compact && (
              <tr><th className="label">Lobby</th><td colSpan={2}>
                <select className="input" aria-label="Who waits in the lobby" value={v.lobby} onChange={(e) => void change({ lobby: e.target.value as LobbyRule })}>{LOBBY_RULES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select>
              </td></tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** What guests read on the closing page when they leave (minutes coming, a link…), up to 280 characters. */
function FollowUp({ value, onSave }: { value: string | null; onSave: (v: string | null) => void }) {
  const [text, setText] = useState(value ?? '');
  useEffect(() => { setText(value ?? ''); }, [value]);
  const dirty = text.trim() !== (value ?? '');
  return (
    <div className="slug-row followup">
      <input className="input" aria-label="A note guests see when they leave" placeholder="For example: minutes and drawings by Friday" maxLength={280} value={text}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && dirty) { e.preventDefault(); onSave(text.trim() || null); } }} />
      <button className="btn sm" disabled={!dirty} onClick={() => onSave(text.trim() || null)}>Save note</button>
    </div>
  );
}

/**
 * Invitations for a meeting: the meeting's page (for hosts), "Copy invitation" and "Download
 * invitation (.ics)". People who do not run the meeting get the invitation for colleagues.
 */
export function MeetingInvite({ meeting, title, startAt, endAt, description, organizer, office, eventId, location, isHost, zone }: {
  meeting: MeetingInfo; title: string; startAt: number; endAt: number; description?: string | null; organizer: PublicUser | null; office: string;
  eventId?: string | null; location?: string | null; isHost: boolean; zone?: string | null;
}) {
  const toast = useToast();
  const [page, setPage] = useState<MeetPublicView | null>(null);
  const inv = invitationFor(meeting, page, { title, startAt, endAt, description, organizer, office, eventId, location });
  const when = whenText(startAt, endAt, zone);
  const pageUrl = page?.url ?? meeting.page ?? null;
  return (
    <section className="meet-invite-block" aria-label="Invitations">
      {isHost && <GuestLinkControls meetingId={meeting.id} onChange={setPage} />}
      <div className="invite-actions">
        <span className="mono faint">ID {formatMeetingId(meeting.id)}</span>
        {pageUrl && !page?.guestUrl && <button className="btn sm ghost" onClick={() => copyText(pageUrl, 'Meeting page copied', toast)}><Glyph name="copy" size={14} />Copy page link</button>}
        <button className="btn sm" onClick={() => copyText(invitationText(inv, when), page?.guestUrl ? 'Invitation copied, with the meeting link and passcode' : 'Invitation copied', toast)}>
          <Glyph name="copy" size={14} />Copy invitation
        </button>
        <button className="btn sm" onClick={() => { saveText(`${safeFile(inv.title)}.ics`, buildIcs(inv, when), 'text/calendar;charset=utf-8'); toast('Invitation saved as an .ics file'); }}>
          <Icon name="download" size={14} />Download invitation (.ics)
        </button>
        <button className="btn sm primary" onClick={() => { const z = zone || Intl.DateTimeFormat().resolvedOptions().timeZone; void emailDraft({ ...invitationEmail(inv, { when, zone: z, office }), ics: buildIcs(inv, when), file: safeFile(inv.title) }, toast); }}>
          <Icon name="send" size={14} />Send by email
        </button>
      </div>
    </section>
  );
}

/** In the Calendar's meeting dialog: a meeting held as a call gets its page and invitation tools. */
export function EventInvite({ ev, users, meId, office }: { ev: CalEvent; users: Map<string, PublicUser>; meId: string; office: string }) {
  const [m, setM] = useState<MeetingInfo | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void window.dex.request('meet.event', { eventId: ev.id }).then((x) => { if (alive) setM(x); }).catch((e: Error) => { if (alive) setProblem(e.message); });
    return () => { alive = false; };
  }, [ev.id]);
  if (problem) return <p className="faint guest-problem" role="status">{`The meeting's invitation tools could not load: ${problem}`}</p>;
  if (!m) return <div className="tl-more"><span className="spinner" /></div>;
  return (
    <div className="field">
      <label>Meeting page, invitations and guests</label>
      <MeetingInvite meeting={m} title={ev.title} startAt={ev.startAt} endAt={ev.endAt} description={ev.description} organizer={users.get(ev.organizerId) ?? null}
        office={office} eventId={ev.id} location={ev.location} isHost={m.hostId === meId || m.coHosts.includes(meId)} zone={ev.timeZone} />
    </div>
  );
}

/**
 * In the Room's title block, beside the app link: the meeting's https address, for someone who has
 * no app installed (they open it in a browser and join as a named guest through the lobby). The
 * host's copy carries the passcode, and turns the browser link on first when it was off; anyone
 * else copies the page's address, and the host gives the passcode.
 */
export function BrowserLinkButton({ meetingId, isHost }: { meetingId: string; isHost: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const copy = async () => {
    setBusy(true);
    try {
      if (isHost) {
        let v = await window.dex.request('meet.public.get', { id: meetingId });
        const turnedOn = !v.guestUrl && !v.problem && !v.enabled;
        if (turnedOn) v = await window.dex.request('meet.public.set', { id: meetingId, enabled: true });
        if (v.guestUrl) copyText(v.guestUrl, turnedOn ? 'Browser link turned on and copied, with the passcode. People who open it wait in the lobby.' : 'Browser link copied, with the passcode. People who open it wait in the lobby.', toast);
        else toast(v.problem ?? 'This meeting has no browser link.', true);
      } else {
        const m = await window.dex.request('meet.get', { id: meetingId });
        if (m.page) copyText(m.page, 'Meeting page copied. To join in a browser, people also need the passcode from the host.', toast);
        else toast('Browser links work through the internet gateway, which is not set up (Control room ▸ Outside the office).', true);
      }
    } catch (e) { toast((e as Error).message, true); }
    setBusy(false);
  };
  return (
    <button className="tb-id" disabled={busy} onClick={() => void copy()} title="Copy the https link: it opens a page with “Open in the app” and “Join in this browser”, for someone with no app installed">
      Browser link<Glyph name="copy" size={13} />
    </button>
  );
}

/** The meeting's page address with a copy button: on meeting cards (the Meet lens, the Calendar). */
export function PageLink({ url, label = 'Copy link' }: { url: string; label?: string }) {
  const toast = useToast();
  return (
    <span className="page-link">
      <span className="mono page-url" title={url}>{url.replace(/^https?:\/\//, '')}</span>
      <button className="tb-link" aria-label={`${label}: ${url}`} onClick={(e) => { e.stopPropagation(); copyText(url, 'Meeting page copied', toast); }}><Glyph name="copy" size={12} />{label}</button>
    </span>
  );
}
