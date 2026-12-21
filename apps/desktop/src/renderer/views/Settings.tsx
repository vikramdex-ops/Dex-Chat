import { useEffect, useRef, useState } from 'react';
import { EmojiPicker } from '../chat/EmojiPicker.tsx';
import { MAX_STAMPS, STAMPS_DEFAULT, setStampsOnHand, stampsOnHand } from '../chat/quick.ts';
import type { Ops, Session } from '@dex/core';
import type { AppState, MessageSound, Settings, Theme } from '../../shared/bridge.ts';
import { playSound } from '../sounds.ts';
import { RemoteSettings } from './Remote.tsx';
import { YourDevices } from './Pairing.tsx';
import { CalendarFeedSettings } from './CalendarFeed.tsx';
import { NetworkDrives } from './NetworkDrives.tsx';
import { OfflineBanner } from '../App.tsx';
import { Avatar, Icon, Popover, Segmented, Toggle, confirmAction, deviceCode, useToast } from '../ui.tsx';
import { UpdateSettings } from '../UpdateUi.tsx';
import { NotificationsCheck } from './NotifyCheck.tsx';
import { WebPushSettings } from './WebApp.tsx';
import { isPhonePlatform } from '../../shared/bridge.ts';
import { setMsgLayout, useMsgLayout } from '../chat/prefs.ts';
import type { MsgLayout } from '../chat/prefs.ts';
import { LANGUAGES, language, setLanguage } from '../i18n/index.ts';
import type { UpdateChannel } from '../../shared/bridge.ts';
import { SpeechSettings } from './SpeechSettings.tsx';
import { remindMinutes } from '../attention-logic.ts';
import { saveKeywords, useKeywords } from '../chat/groupRules.ts';
import { MAX_KEYWORDS } from '@dex/core/groups';
import type { RemindAfter } from '../attention-logic.ts';

export function SettingsView({ state, session }: { state: AppState; session: Session }) {
  const toast = useToast();
  const live = state.phase === 'ready';
  const msgLayout = useMsgLayout();
  const [name, setName] = useState(session.me.displayName);
  const [title, setTitle] = useState(session.me.title ?? '');
  const [status, setStatus] = useState(session.me.statusText ?? '');
  const [statusEmoji, setStatusEmoji] = useState(session.me.statusEmoji ?? '');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [check, setCheck] = useState(false);
  const emojiBtn = useRef<HTMLButtonElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const dirty = name.trim() !== session.me.displayName || title.trim() !== (session.me.title ?? '') || status.trim() !== (session.me.statusText ?? '') || statusEmoji !== (session.me.statusEmoji ?? '');

  const saveProfile = async () => {
    try {
      await window.dex.request('me.update', { displayName: name, title: title.trim() || null, statusText: status.trim() || null, statusEmoji: statusEmoji || null });
      toast('Profile saved');
    } catch (e) { toast((e as Error).message, true); }
  };
  const set = (patch: Partial<AppState['settings']>) => void window.dex.setSettings(patch);
  const [contact, setContact] = useState({ phone: session.me.profile.phone ?? '', extension: session.me.profile.extension ?? '', location: session.me.profile.location ?? '', birthday: session.me.profile.birthday ?? '' });
  const contactDirty = contact.phone !== (session.me.profile.phone ?? '') || contact.extension !== (session.me.profile.extension ?? '')
    || contact.location !== (session.me.profile.location ?? '') || contact.birthday !== (session.me.profile.birthday ?? '');
  const saveContact = async () => {
    try {
      await window.dex.request('me.profile', { phone: contact.phone || null, extension: contact.extension || null, ...(session.me.profile.seatId ? {} : { location: contact.location || null }), birthday: contact.birthday || null });
      toast('Contact details saved');
    } catch (e) { toast((e as Error).message, true); }
  };

  return (
    <div className="view prefs-view">
      <OfflineBanner state={state} />
      <div className="prefs">
      <PrefsIndex root={settingsRef} />
      <div className="settings" ref={settingsRef}>
        <section>
          <h3>Profile</h3>
          <form className="form-grid" onSubmit={(e) => { e.preventDefault(); if (dirty) void saveProfile(); }}>
            <div className="full" style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <Avatar user={{ id: session.me.id, displayName: name || '?' }} size="lg" />
              <div>
                <div style={{ fontWeight: 600 }}>{session.me.displayName}</div>
                <div className="faint mono">{session.me.account}</div>
              </div>
            </div>
            <div className="field"><label htmlFor="s-name">Display name</label>
              <input id="s-name" className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} disabled={!live} /></div>
            <div className="field"><label htmlFor="s-title">Job title</label>
              <input id="s-title" className="input" value={title} maxLength={80} placeholder="e.g. Piping Engineer" onChange={(e) => setTitle(e.target.value)} disabled={!live} /></div>
            <div className="field full"><label htmlFor="s-status">Status message</label>
              <div className="status-row">
                <button type="button" ref={emojiBtn} className="btn status-emoji" onClick={() => setEmojiOpen(!emojiOpen)} aria-label="Status emoji" disabled={!live}>{statusEmoji || '🙂'}</button>
                <input id="s-status" className="input" value={status} maxLength={120} placeholder="What are you working on?" onChange={(e) => setStatus(e.target.value)} disabled={!live} />
              </div>
              {emojiOpen && (
                <Popover anchor={emojiBtn.current} onClose={() => setEmojiOpen(false)} className="emoji-pop-wrap" align="start">
                  <EmojiPicker onPick={(e) => { setStatusEmoji(e.startsWith(':') ? '' : e); setEmojiOpen(false); }} onClose={() => setEmojiOpen(false)} />
                </Popover>
              )}
            </div>
            <div className="full row-actions" style={{ justifyContent: 'flex-end' }}>
              <button className="btn primary" disabled={!dirty || !live || !name.trim()} title={!live ? 'Waiting for the office hub…' : !name.trim() ? 'Your name cannot be empty' : !dirty ? 'Nothing has changed yet' : undefined}>Save profile</button>
            </div>
          </form>
        </section>

        <section>
          <h3>Contact details</h3>
          <form className="form-grid" onSubmit={(e) => { e.preventDefault(); if (contactDirty) void saveContact(); }}>
            <div className="field"><label htmlFor="s-ext">Extension</label>
              <input id="s-ext" className="input" value={contact.extension} maxLength={12} onChange={(e) => setContact({ ...contact, extension: e.target.value })} disabled={!live} /></div>
            <div className="field"><label htmlFor="s-phone">Phone</label>
              <input id="s-phone" className="input" value={contact.phone} maxLength={40} onChange={(e) => setContact({ ...contact, phone: e.target.value })} disabled={!live} /></div>
            <div className="field"><label htmlFor="s-seat">Seat or location</label>
              {session.me.profile.seatId
                ? <><input id="s-seat" className="input mono" value={session.me.profile.location ?? session.me.profile.seatId} readOnly aria-describedby="s-seat-note" /><span id="s-seat-note" className="faint field-note">From the floor plan. The office manager moves seats.</span></>
                : <input id="s-seat" className="input" value={contact.location} maxLength={80} placeholder="Bay 2, Desk 4" onChange={(e) => setContact({ ...contact, location: e.target.value })} disabled={!live} />}</div>
            <div className="field"><label htmlFor="s-bday">Birthday (MM-DD)</label>
              <input id="s-bday" className="input" value={contact.birthday} maxLength={5} placeholder="06-30" onChange={(e) => setContact({ ...contact, birthday: e.target.value })} disabled={!live} /></div>
            <div className="full row-actions" style={{ justifyContent: 'space-between' }}>
              <span className="faint" style={{ fontSize: 12.5 }}>Your department, designation and manager are set by an administrator.</span>
              <button className="btn primary" disabled={!contactDirty || !live} title={!live ? 'Waiting for the office hub…' : !contactDirty ? 'Nothing has changed yet' : undefined}>Save contact details</button>
            </div>
          </form>
        </section>

        <section>
          <h3>Appearance</h3>
          <div className="setting">
            <Icon name="sun" className="lead" />
            <div className="txt"><div>Theme</div><div className="faint">Follows Windows unless you choose otherwise.</div></div>
            <Segmented<Theme> label="Theme" value={state.settings.theme} onChange={(theme) => set({ theme })} options={[
              { value: 'system', label: 'System', icon: 'laptop' },
              { value: 'light', label: 'Light', icon: 'sun' },
              { value: 'dark', label: 'Dark', icon: 'moon' },
            ]} />
          </div>
          <div className="setting">
            <Icon name="rows" className="lead" />
            <div className="txt"><div>Density</div><div className="faint">Compact fits more messages and conversations on screen.</div></div>
            <Segmented<Settings['density']> label="Density" value={state.settings.density} onChange={(density) => set({ density })} options={[
              { value: 'comfortable', label: 'Comfortable' },
              { value: 'compact', label: 'Compact' },
            ]} />
          </div>
          <div className="setting">
            <Icon name="chat" className="lead" />
            <div className="txt"><div>Messages drawn as</div><div className="faint">Spine: messages hang off a timeline rule. Cards: a compact card each, yours on the right. This PC only.</div></div>
            <Segmented<MsgLayout> label="Messages drawn as" value={msgLayout} onChange={setMsgLayout} options={[
              { value: 'spine', label: 'Spine' }, { value: 'cards', label: 'Cards' },
            ]} />
          </div>
          <div className="setting">
            <Icon name="globe" className="lead" />
            <div className="txt"><div>Language</div><div className="faint">The app's own words. What people write and their names are never translated.</div></div>
            <select className="input lang-pick" aria-label="Language" value={language()} onChange={(e) => {
              // every screen is drawn again in the new language (the desktop window does not navigate, so no page reload)
              void setLanguage(e.target.value).then(() => window.dispatchEvent(new Event('dex-redraw')));
            }}>
              {LANGUAGES.map((l) => <option key={l.code} value={l.code} translate="no">{l.native}{l.native !== l.name ? ` · ${l.name}` : ''}</option>)}
            </select>
          </div>
          <div className="setting">
            <Icon name="clock" className="lead" />
            <div className="txt"><div>Time format</div><div className="faint">How times show in conversations, the Calendar and the Desk.</div></div>
            <Segmented<'system' | '12' | '24'> label="Time format" value={state.settings.timeFormat ?? 'system'} onChange={(timeFormat) => set({ timeFormat })} options={[
              { value: 'system', label: 'Windows' }, { value: '12', label: '1:30 PM' }, { value: '24', label: '13:30' },
            ]} />
          </div>
          <div className="setting">
            <Icon name="textsize" className="lead" />
            <div className="txt"><div>Text size</div><div className="faint">Makes everything larger or smaller. <span className="mono">Ctrl</span>+<span className="mono">=</span> and <span className="mono">Ctrl</span>+<span className="mono">-</span> work too.</div></div>
            <Segmented<Settings['textSize']> label="Text size" value={state.settings.textSize} onChange={(textSize) => set({ textSize })} options={[
              { value: 90, label: 'Small' },
              { value: 100, label: 'Default' },
              { value: 110, label: 'Large' },
              { value: 125, label: 'Larger' },
            ]} />
          </div>
        </section>

        <section>
          <h3>Privacy</h3>
          <div className="setting">
            <Icon name="eye" className="lead" />
            <div className="txt"><div>Show when I've seen messages</div><div className="faint">Colleagues' notches fill in as you see their messages. Turn off and you will not see when they have seen yours either.</div></div>
            <Toggle label="Show when I've seen messages" checked={session.me.readReceipts !== false} onChange={(v) => void window.dex.request('me.update', { readReceipts: v }).catch((e: Error) => toast(e.message, true))} />
          </div>
        </section>

        <section>
          <h3>Stamps on hand</h3>
          <StampsOnHand />
        </section>

        <section>
          <h3>Notifications</h3>
          <div className="setting wide-choice">
            <Icon name="bell" className="lead" />
            <div className="txt"><div>Ping me for</div><div className="faint">Reminders and meetings always ping you.</div></div>
            <Segmented<Settings['notifyFor']> label="Ping me for" value={state.settings.notifyFor} onChange={(notifyFor) => set({ notifyFor })} options={[
              { value: 'all', label: 'Every message' },
              { value: 'mentions', label: "Only what's addressed to me" },
              { value: 'none', label: 'Only reminders and meetings' },
            ]} />
          </div>
          <MyKeywords />
          <div className="setting">
            <Icon name="volume" className="lead" />
            <div className="txt"><div>Sound</div><div className="faint">Plays with each notification.</div></div>
            <Segmented<MessageSound> label="Sound" value={state.settings.sound} onChange={(sound) => { set({ sound }); playSound(sound, 0.6, true); }} options={[
              { value: 'chime', label: 'Chime' },
              { value: 'tick', label: 'Tick' },
              { value: 'drop', label: 'Drop' },
              { value: 'none', label: 'Off' },
            ]} />
          </div>
          <div className="setting">
            <Icon name="moon" className="lead" />
            <div className="txt"><div>Quiet hours</div><div className="faint">No message notifications or sounds between these times, every day. Reminders and meetings still notify.</div></div>
            <span className="quiet-hours">
              <Toggle label="Quiet hours" checked={!!state.settings.quietFrom} onChange={(v) => set(v ? { quietFrom: '19:00', quietTo: '09:00' } : { quietFrom: null, quietTo: null })} />
              {state.settings.quietFrom && <>
                <input type="time" className="input" aria-label="Quiet from" value={state.settings.quietFrom} onChange={(e) => e.target.value && set({ quietFrom: e.target.value })} />
                <span className="faint">to</span>
                <input type="time" className="input" aria-label="Quiet until" value={state.settings.quietTo ?? '09:00'} onChange={(e) => e.target.value && set({ quietTo: e.target.value })} />
              </>}
            </span>
          </div>
          {state.platform === 'win32' && <div className="setting">
            <Icon name="moon" className="lead" />
            <div className="txt"><div>Follow Windows focus</div><div className="faint">While Windows Focus assist or Do not disturb is on, you show as No interruptions, “Focus on this PC”. When it ends, your status goes back. A status you set yourself stays.</div></div>
            <Toggle label="Follow Windows focus" checked={state.settings.followWindowsFocus === true} onChange={(v) => set({ followWindowsFocus: v })} />
          </div>}
          <div className="setting">
            <Icon name="eye" className="lead" />
            <div className="txt"><div>Show message text in notifications</div><div className="faint">Turn off if others can see your screen.</div></div>
            <Toggle label="Show message text in notifications" checked={state.settings.showPreviews} onChange={(v) => set({ showPreviews: v })} />
          </div>
          {!isPhonePlatform(state.platform) && <><div className="setting">
            <Icon name="bell" className="lead" />
            <div className="txt"><div>Remind me of unread messages</div><div className="faint">If Direct messages or mentions are still unread while you are away from the app, one more notification sums them up. Not during No interruptions, quiet hours or a Room.</div></div>
            <Segmented<RemindAfter> label="Remind me of unread messages" value={remindMinutes(state.settings.remindAfter)} onChange={(remindAfter) => set({ remindAfter })} options={[
              { value: 0, label: 'Off' },
              { value: 5, label: '5 min' },
              { value: 15, label: '15 min' },
              { value: 30, label: '30 min' },
            ]} />
          </div>
          <div className="setting">
            <Icon name="unread" className="lead" />
            <div className="txt"><div>While you were away</div><div className="faint">Coming back after a minute or more, see what arrived, by conversation, with Mark all read.</div></div>
            <Toggle label="While you were away" checked={state.settings.awayList !== false} onChange={(v) => set({ awayList: v })} />
          </div></>}
          <ToolNoticeGroups />
        </section>

        {state.platform === 'android' && <section>
          <h3>Background</h3>
          <div className="setting">
            <Icon name="tray" className="lead" />
            <div className="txt"><div>Stay connected in the background</div><div className="faint">So messages, reminders and calls reach you when the app is closed. Android shows a quiet notification while this is on.</div></div>
            <Toggle label="Stay connected in the background" checked={state.settings.closeToTray} onChange={(v) => set({ closeToTray: v })} />
          </div>
          {window.dex.phone && <div className="setting">
            <Icon name="bell" className="lead" />
            <div className="txt"><div>Notifications check</div><div className="faint">Battery, autostart and notification settings that phone makers use to stop background apps, and how to fix each.</div></div>
            <button className="btn" onClick={() => setCheck(true)}>Check</button>
          </div>}
        </section>}
        {check && <NotificationsCheck state={state} onClose={() => setCheck(false)} />}
        {state.platform === 'ios-web' && <WebPushSettings state={state} />}

        {!isPhonePlatform(state.platform) && <section>
          <h3>Start-up and windows</h3>
          <div className="setting">
            <Icon name="power" className="lead" />
            <div className="txt"><div>Start when I sign in to Windows</div><div className="faint">Opens quietly in the notification area.</div></div>
            <Toggle label="Start when I sign in" checked={state.settings.startAtLogin} onChange={(v) => set({ startAtLogin: v })} />
          </div>
          <div className="setting">
            <Icon name="tray" className="lead" />
            <div className="txt"><div>Keep running when the window is closed</div><div className="faint">So you keep receiving messages and calls. Quit from the tray icon.</div></div>
            <Toggle label="Keep running in the tray" checked={state.settings.closeToTray} onChange={(v) => set({ closeToTray: v })} />
          </div>
          {state.platform === 'win32' && session.me.role !== 'guest' && <div className="setting">
            <Icon name="share-out" className="lead" />
            <div className="txt"><div>Show “Send to” in Explorer</div><div className="faint">Right-click files or a folder ▸ Send to ▸ Dexterity Connect. Turn it off to take it out of the menu.</div></div>
            <Toggle label="Show Send to in Explorer" checked={state.settings.sendTo !== false} onChange={(v) => set({ sendTo: v })} />
          </div>}
        </section>}

        {!isPhonePlatform(state.platform) && <SpeechSettings />}
        <YourDevices state={state} />
        {session.me.role !== 'guest' && <NetworkDrives state={state} />}
        <CalendarFeedSettings state={state} session={session} />
        <RemoteSettings state={state} />

        <section>
          <h3>Office hub</h3>
          <div className="setting">
            <Icon name="server" className="lead" />
            <div className="txt">
              <div>{session.hub.name} <span className="faint">· version {session.hub.version}</span></div>
              <div className="faint mono selectable">{state.hub?.host ? `${state.hub.host}:${state.hub.port}` : `via ${state.hub?.gateway?.replace(/^https?:\/\//, '') ?? 'the gateway'}`}</div>
            </div>
            <span className={`chip ${live ? 'ok' : 'warn'}`}>{live ? 'Connected' : 'Reconnecting'}</span>
          </div>
          <div className="setting">
            <Icon name="lock" className="lead" />
            <div className="txt">
              <div>Hub certificate fingerprint</div>
              <div className="faint mono selectable" style={{ wordBreak: 'break-all' }}>{state.hub?.fingerprint}</div>
            </div>
          </div>
          <div className="setting">
            <Icon name="laptop" className="lead" />
            <div className="txt"><div>{isPhonePlatform(state.platform) ? 'This phone' : 'This PC'}</div><div className="faint">{isPhonePlatform(state.platform) ? '' : `${state.account.domain}\\${state.account.username} · `}{state.account.hostname} · device code <span className="mono">{deviceCode(state.deviceId)}</span></div></div>
            <button className="btn" onClick={() => void confirmAction({ title: 'Disconnect from this hub? You can join it or another hub again from the welcome screen.', confirm: 'Disconnect', danger: true }).then((ok) => { if (ok) void window.dex.forgetHub(); })}>Disconnect</button>
          </div>
        </section>

        <section>
          <h3>Updates</h3>
          <UpdateSettings state={state} />
          {state.platform !== 'ios-web' && <>
          <div className="setting">
            <Icon name="list" className="lead" />
            <div className="txt"><div>Update channel</div><div className="faint">Beta gets new features first, from builds still being tested.</div></div>
            <Segmented<UpdateChannel> label="Update channel" value={state.settings.updateChannel} onChange={(updateChannel) => set({ updateChannel })} options={[
              { value: 'stable', label: 'Stable' },
              { value: 'beta', label: 'Beta' },
            ]} />
          </div>
          <div className="setting">
            <Icon name="tray" className="lead" />
            <div className="txt"><div>Download updates automatically</div><div className="faint">In the background; nothing installs until you restart or quit.</div></div>
            <Toggle label="Download updates automatically" checked={state.settings.autoDownloadUpdates} onChange={(v) => set({ autoDownloadUpdates: v })} />
          </div>
          </>}
        </section>

        <section>
          <h3>About</h3>
          <div className="setting">
            <Icon name="info" className="lead" />
            <div className="txt"><div>Dexterity Connect {state.version}</div><div className="faint">Dexterity Design Services Pvt. Ltd. · works entirely on the office network</div></div>
          </div>
        </section>
      </div>
      </div>
    </div>
  );
}

/**
 * The sections as a numbered index beside them, with a filter. The index reads the sections from the
 * page itself (some are drawn by other components, some only on some platforms), numbers each heading
 * so a number stays put while filtering, marks the ones on screen, and jumps to one on a click.
 */
function PrefsIndex({ root }: { root: React.RefObject<HTMLDivElement | null> }) {
  const [items, setItems] = useState<Array<{ el: HTMLElement; title: string; no: string }>>([]);
  const [seen, setSeen] = useState<ReadonlySet<HTMLElement>>(new Set());
  const [q, setQ] = useState('');
  const [miss, setMiss] = useState<ReadonlySet<HTMLElement>>(new Set());

  useEffect(() => {
    const box = root.current;
    if (!box) return;
    const collect = () => {
      const next: Array<{ el: HTMLElement; title: string; no: string }> = [];
      for (const el of box.querySelectorAll<HTMLElement>(':scope > section')) {
        const h = el.querySelector<HTMLElement>(':scope > h3');
        if (!h?.textContent) continue;
        const no = String(next.length + 1).padStart(2, '0');
        h.dataset.no = no;
        next.push({ el, title: h.textContent, no });
      }
      setItems((prev) => prev.length === next.length && prev.every((p, i) => p.el === next[i].el && p.title === next[i].title) ? prev : next);
    };
    collect();
    const mo = new MutationObserver(collect);
    mo.observe(box, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, [root]);

  useEffect(() => {
    const scroller = root.current?.closest('.sheet-body') ?? null;
    const io = new IntersectionObserver((es) => setSeen((prev) => {
      const n = new Set(prev);
      for (const e of es) if (e.isIntersecting) n.add(e.target as HTMLElement); else n.delete(e.target as HTMLElement);
      return n;
    }), { root: scroller, rootMargin: '-8% 0px -12% 0px' });
    for (const i of items) io.observe(i.el);
    return () => io.disconnect();
  }, [items, root]);

  // the filter hides the rows that do not match; a section whose heading matches keeps all its rows
  useEffect(() => {
    const words = q.trim().toLowerCase();
    const missed = new Set<HTMLElement>();
    for (const { el, title } of items) {
      const whole = !words || title.toLowerCase().includes(words);
      let any = whole;
      for (const row of el.querySelectorAll<HTMLElement>(':scope > :not(h3)')) {
        const hit = whole || (row.textContent ?? '').toLowerCase().includes(words)
          || [...row.querySelectorAll<HTMLElement>('[aria-label], [placeholder]')].some((c) => `${c.getAttribute('aria-label') ?? ''} ${c.getAttribute('placeholder') ?? ''}`.toLowerCase().includes(words));
        if (hit) { any = true; delete row.dataset.miss; } else row.dataset.miss = '';
      }
      if (any) delete el.dataset.miss; else { el.dataset.miss = ''; missed.add(el); }
    }
    setMiss(missed);
  }, [q, items]);

  const go = (el: HTMLElement) => {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.classList.remove('prefs-flash');
    void el.offsetWidth;
    el.classList.add('prefs-flash');
  };
  return (
    <nav className="prefs-index" aria-label="Preferences sections">
      <h1>Preferences</h1>
      <div className="prefs-find">
        <Icon name="search" size={14} />
        <input className="input" type="search" value={q} placeholder="Find a setting" aria-label="Find a setting" onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { const first = items.find((i) => !miss.has(i.el)); if (first) go(first.el); } if (e.key === 'Escape' && q) { e.stopPropagation(); setQ(''); } }} />
      </div>
      <ol className="prefs-list">
        {items.map((i) => (
          <li key={i.no}>
            <button type="button" className={`${seen.has(i.el) ? 'seen' : ''}${miss.has(i.el) ? ' miss' : ''}`} disabled={miss.has(i.el)} onClick={() => go(i.el)}>
              <span className="mono">{i.no}</span>{i.title}
            </button>
          </li>
        ))}
      </ol>
      {q.trim() && items.length > 0 && miss.size === items.length && <p className="faint prefs-none">No setting matches “{q.trim()}”.</p>}
    </nav>
  );
}

/** The stamps kept on hand in the Stamp flyout of the spine tool column: up to four. */
/** "From Dexterity One" and other tools: each kind of notice they send through Nib, on or off (docs/TOOL-NOTICES.md "Groups"). */
function ToolNoticeGroups() {
  const toast = useToast();
  const [groups, setGroups] = useState<Ops['me.toolNotices']['res']>([]);
  useEffect(() => { void window.dex.request('me.toolNotices', undefined).then(setGroups).catch(() => {}); }, []);
  const tools = [...new Set(groups.map((g) => g.botId))];
  const flip = (botId: string, group: string, on: boolean) => {
    setGroups((gs) => gs.map((g) => (g.botId === botId && g.group === group ? { ...g, muted: !on } : g)));
    void window.dex.request('me.toolNotices.mute', { botId, group, muted: !on }).catch((e: Error) => {
      toast(e.message, true);
      setGroups((gs) => gs.map((g) => (g.botId === botId && g.group === group ? { ...g, muted: on } : g)));
    });
  };
  return <>{tools.map((botId) => {
    const mine = groups.filter((g) => g.botId === botId);
    return (
      <div className="setting tool-groups" key={botId}>
        <Icon name="bot" className="lead" />
        <div className="txt"><div>From {mine[0].tool}</div><div className="faint">What it tells you through Nib. Turn off what you do not need here.</div></div>
        <span className="tool-group-list">
          {mine.map((g) => <span key={g.group} className="tool-group"><span>{g.group}</span><Toggle label={`${g.group} from ${g.tool}`} checked={!g.muted} onChange={(v) => flip(botId, g.group, v)} /></span>)}
        </span>
      </div>
    );
  })}</>;
}

/** My keywords: a message with one notifies me like an @ mention, also in groups set to "Mentions and replies only". */
function MyKeywords() {
  const toast = useToast();
  const words = useKeywords();
  const [text, setText] = useState('');
  const save = (list: string[], ok: string) => void saveKeywords(list).then(() => toast(ok)).catch((e: Error) => toast(e.message, true));
  const add = () => {
    const w = text.trim();
    if (w.length < 2) return;
    setText('');
    save([...words, w], `“${w}” notifies you now`);
  };
  return (
    <div className="setting keyword-setting">
      <Icon name="at" className="lead" />
      <div className="txt">
        <div>My keywords</div>
        <div className="faint">A message with one of these notifies you like an @ mention, also in groups set to “Mentions and replies only”. A project number, a line number, your discipline.</div>
        {words.length > 0 && (
          <div className="chip-row keyword-chips" aria-label="My keywords">
            {words.map((w) => (
              <span key={w} className="chip" translate="no">{w}
                <button type="button" className="chip-x" aria-label={`Remove ${w}`} title={`Remove ${w}`} onClick={() => save(words.filter((x) => x !== w), `“${w}” removed`)}><Icon name="x" size={11} /></button>
              </span>
            ))}
          </div>
        )}
      </div>
      <form className="keyword-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input className="input" maxLength={40} placeholder={words.length >= MAX_KEYWORDS ? 'Up to 20' : 'e.g. P-12513'} aria-label="Add a keyword" disabled={words.length >= MAX_KEYWORDS} value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn sm" disabled={text.trim().length < 2 || words.length >= MAX_KEYWORDS}>Add</button>
      </form>
    </div>
  );
}

function StampsOnHand() {
  const [list, setList] = useState(stampsOnHand());
  const [editing, setEditing] = useState<number | null>(null);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const save = (next: string[]) => { setStampsOnHand(next); setList(stampsOnHand()); setEditing(null); };
  return (
    <div className="setting">
      <Icon name="stamp" className="lead" />
      <div className="txt"><div>In the Stamp flyout</div><div className="faint">One click to stamp a message. Keep up to four.</div></div>
      <div className="stamp-pick" role="group" aria-label="Stamps on hand">
        {Array.from({ length: MAX_STAMPS }, (_, i) => (
          <button key={i} ref={(el) => { refs.current[i] = el; }} className={`stamp${list[i] ? '' : ' empty'}`} aria-label={list[i] ? `Stamp ${i + 1}: ${list[i]}` : `Stamp ${i + 1}: empty`} onClick={() => setEditing(i)}>
            {list[i] ?? <Icon name="plus" size={14} />}
          </button>
        ))}
        <button className="link" onClick={() => save(STAMPS_DEFAULT)}>Reset</button>
      </div>
      {editing !== null && (
        <Popover anchor={refs.current[editing] ?? null} onClose={() => setEditing(null)} className="emoji-pop-wrap">
          {list[editing] && list.length > 1 && <div className="stamp-clear"><button className="link" onClick={() => save(list.filter((_, j) => j !== editing))}>Leave this slot empty</button></div>}
          <EmojiPicker onClose={() => setEditing(null)} onPick={(e) => {
            if (e.startsWith(':')) return;
            const next = list.slice();
            if (editing < next.length) next[editing] = e; else next.push(e);
            save(next);
          }} />
        </Popover>
      )}
    </div>
  );
}
