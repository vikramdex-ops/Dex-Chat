// Control room → Integrations → Dexterity One: day sheets into One's daily log (Connect feature I2;
// docs/ONE-DAYLOG.md). The settings are made in One (Settings ▸ Integrations ▸ Dexterity Connect ▸ Day
// sheets from Connect) and pasted here once. The token stays on the hub, sealed; it is never shown again.
import { useCallback, useEffect, useState } from 'react';
import type { OneAdminView, OneTestResult, PublicUser } from '@dex/core';
import { relativeTime, useToast, confirmAction } from '../ui.tsx';
import './zoho.css';

export function OneAdmin({ live, users }: { live: boolean; users: PublicUser[] }) {
  const toast = useToast();
  const [v, setV] = useState<OneAdminView | null>(null);
  const [settings, setSettings] = useState('');
  const [busy, setBusy] = useState<'' | 'save' | 'test' | 'send' | 'clear' | 'release' | 'adopt'>('');
  const [test, setTest] = useState<OneTestResult | null>(null);
  const adopt = useCallback((x: OneAdminView) => { setV(x); setSettings(''); }, []);
  useEffect(() => {
    if (!live) return;
    void window.dex.request('admin.one.get').then(adopt).catch(() => {});
    return window.dex.onHubEvent((n, d) => { if (n === 'admin.one') setV(d as OneAdminView); });
  }, [live, adopt]);
  if (!v) return null;

  const run = async <T,>(kind: typeof busy, f: () => Promise<T>): Promise<T | null> => {
    setBusy(kind);
    try { return await f(); } catch (e) { toast((e as Error).message, true); return null; } finally { setBusy(''); }
  };
  const save = () => void run('save', async () => {
    adopt(await window.dex.request('admin.one.set', { settings: settings.trim() }));
    setTest(null);
    toast('Dexterity One saved. Test it next.');
  });
  const check = () => void run('test', async () => setTest(await window.dex.request('admin.one.test')));
  const sendNow = () => void run('send', async () => adopt(await window.dex.request('admin.one.send')));
  const clear = async () => {
    if (!(await confirmAction({ title: 'Stop sending day sheets to Dexterity One?', body: 'Days still waiting are dropped. Paste One’s settings again to start.', confirm: 'Stop sending', danger: true }))) return;
    void run('clear', async () => { adopt(await window.dex.request('admin.one.set', { clear: true })); setTest(null); });
  };
  const release = async () => {
    if (!(await confirmAction({ title: 'Let these cancellations through?', body: 'Do this only after checking in Dexterity One that those leaves really were cancelled or rejected. Their leave notes in Connect are then taken off.', confirm: 'Let them through', cancel: 'Keep them held', danger: true }))) return;
    void run('release', async () => { adopt(await window.dex.request('admin.one.release')); toast('The held cancellations go through on the next read.'); });
  };
  const takeOver = async () => {
    if (!(await confirmAction({ title: 'Take this server as the office’s Dexterity One?', body: 'Everyone’s link to their One account is made afresh (by email, or by signing in once). Leave notes already in Connect stay.', confirm: 'Take it over', cancel: 'Not yet', danger: true }))) return;
    void run('adopt', async () => { adopt(await window.dex.request('admin.one.adopt')); toast('Taken as this office’s Dexterity One. People are being linked again.'); });
  };
  const shown = test ?? v.lastTest;
  const name = (id: string) => users.find((u) => u.id === id)?.displayName ?? 'Someone';

  return (
    <section className="card zoho-admin" aria-labelledby="one-admin-h">
      <div className="eyebrow" id="one-admin-h">Dexterity One · the daily log</div>
      <p className="muted">With this, each day sheet sent to Nib also goes into that person’s daily log in Dexterity One, a few seconds after the wrap-up, and again when they change it. One’s daily log is the record: a line someone changes in One is never overwritten from here. Each person is linked to their own Dexterity One account: by the email in the Directory when it names one person in both apps, otherwise by signing in to Dexterity One once from Nib. Each person can turn this off for themselves.</p>
      {v.configured
        ? <div className="faint mono">{v.url}{v.fingerprint ? ` · certificate ${v.fingerprint.slice(0, 16)}…` : ''}</div>
        : <div className="faint">Not connected. In Dexterity One, an administrator opens Settings ▸ Integrations ▸ Dexterity Connect ▸ Day sheets from Connect, makes a token, and pastes the settings it shows here.</div>}
      <form className="zoho-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label className="field"><span className="label">Settings from Dexterity One</span>
          <textarea className="input mono" rows={3} value={settings} spellCheck={false} autoComplete="off" placeholder={v.configured ? 'Saved. Paste new settings to replace them' : '{"one": {"url": "https://…", "fingerprint": "…", "token": "dxo_…"}}'} onChange={(e) => setSettings(e.target.value)} />
          <span className="faint">Kept on the hub, sealed; never shown again or sent to anyone’s PC. One is trusted only by the certificate named in them.</span>
        </label>
        {shown && <div className={`chip ${shown.ok ? 'ok' : 'warn'}`} role="status">{shown.ok ? `Dexterity One answered · ${relativeTime(shown.at)}` : shown.error}</div>}
        <div className="row-actions">
          <button className="btn primary" disabled={!live || !!busy || !settings.trim()}>Save</button>
          <button type="button" className="btn" disabled={!live || !!busy || !v.configured} onClick={check}>{busy === 'test' ? 'Testing…' : 'Test'}</button>
          {v.configured && <button type="button" className="btn ghost" disabled={!live || !!busy || !v.waiting && !v.failing.length} onClick={sendNow}>{busy === 'send' ? 'Sending…' : 'Send now'}</button>}
          {v.configured && <button type="button" className="btn ghost danger" disabled={!live || !!busy} onClick={() => void clear()}>Stop</button>}
        </div>
      </form>
      {v.configured && v.foreign && (
        <div className="chip warn" role="alert">
          The server at this address is not the Dexterity One this office was linked to (its database was replaced or restored). Nothing is read from it or changed here until you confirm.
          <button type="button" className="btn sm" disabled={!live || !!busy} onClick={() => void takeOver()}>This is our Dexterity One now</button>
        </div>
      )}
      {v.configured && v.held && (
        <div className="chip warn" role="alert">
          {`Dexterity One’s last answer would take ${v.held.n} of ${v.held.of} leave notes off at once (${relativeTime(v.held.at)}). They are held: nothing was changed.`}
          <button type="button" className="btn sm" disabled={!live || !!busy} onClick={() => void release()}>They were cancelled in One: let them through</button>
        </div>
      )}
      {v.configured && <div className="faint">{v.links === 1 ? '1 person linked to their Dexterity One account.' : `${v.links ?? 0} people linked to their Dexterity One account.`}</div>}
      {v.configured && <div className="faint">{v.waiting === 0 ? 'Nothing waiting.' : v.waiting === 1 ? '1 day sheet waiting to go.' : `${v.waiting} day sheets waiting to go.`}</div>}
      {v.failing.length > 0 && (
        <div className="list" aria-label="Day sheets One did not take">
          {v.failing.map((f) => (
            <div key={`${f.userId}:${f.date}`} className="list-row">
              <div className="txt"><div>{name(f.userId)} · {f.date}</div><div className="faint">{f.error}{f.tries > 1 ? ` (${f.tries} tries)` : ''}</div></div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
