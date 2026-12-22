// Dexterity Connect — Electron main process.
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, session, shell, Tray } from 'electron';
import type { OpName } from '@dex/core';
import type { BadgeLook, JoinRequest, Settings } from '../shared/bridge.ts';
import { detectAccount } from './account.ts';
import { Controller } from './controller.ts';
import { loadConfig, loadEncKeys, loadIdentity, saveConfig } from './persist.ts';
import { Updater } from './updater.ts';
import { cachedFile, handleFileScheme, openFile, pruneCache, registerFileScheme, saveFile, saveSupportFile, supportFolder, uploadFile, useEncryption } from './files.ts';
import { safeRelativePath } from '@dex/core/assist';
import { wireSupportService } from './assist/service.ts';
import { editInSlate, slateExe, stopWatching } from './slate.ts';
import { PeerNet } from './peer.ts';
import { installedTools, openToolLink } from './tools.ts';
import { guardFrames, handleMiniAppScheme } from './miniapps.ts';
import { Drives, readTestHook } from './drives.ts';
import { signWith } from '@dex/core';
import type { HubAccess, UploadSource } from './files.ts';
import { appLog } from './applog.ts';
import { wireAssist } from './assist/index.ts';
import { dropIndexKey, indexKey } from './localindex.ts';
import { openTempCopy, pruneTempCopies, saveBytes } from './viewer.ts';
import type { Opened } from './opening.ts';
import { mailtoOk, openMailDraft, pruneMailDrafts } from './maildraft.ts';
import { fetchLikeBrowser, zohoSignIn } from './zoho.ts';
import { wireSpeech } from './speech.ts';
import { modelPcHost, type ModelPcHost } from './modelpc.ts';
import { applySendTo } from './sendto.ts';
import { watchWindowsFocus } from './winfocus.ts';
import { focusOn } from '../shared/winfocus.ts';
import { parseShare, sendToLink, sendToPaths } from '@dex/core/share';

const APP_ID = 'in.co.dexteritydesign.connect';
const PROTOCOL = 'dexconnect';
const isWin = process.platform === 'win32';
const devUrl = process.env.VITE_DEV_SERVER_URL;

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let controller: Controller | null = null;
let modelPc: ModelPcHost | null = null;
/** The office signed in to last (its search index key is dropped on sign-out or removal). */
let lastHubId: string | null = null;
let updater: Updater | null = null;
let quitting = false;
/**
 * This PC's drive letters, for share paths in messages (drives.ts). DEXCONNECT_TEST_DRIVES is a
 * TEST-ONLY fake map, honoured only in a development (unpackaged) build when it is set.
 */
const drives = new Drives({
  platform: process.platform,
  testHook: () => readTestHook(process.env.DEXCONNECT_TEST_DRIVES, app.isPackaged),
  open: (p) => shell.openPath(p),
  show: (p) => shell.showItemInFolder(p),
});
if (readTestHook(process.env.DEXCONNECT_TEST_DRIVES, app.isPackaged)) (globalThis as { __dexTestShell?: unknown }).__dexTestShell = drives.testShell;
/** A link on the command line, or Explorer's Send to (`--share <paths…>`, docs/SEND-TO.md). */
function linkIn(argv: string[]): string | null {
  const sent = sendToPaths(argv, [process.execPath, ...(process.defaultApp && argv[1] ? [argv[1], path.resolve(argv[1])] : [])]);
  if (sent?.length) return sendToLink(sent);
  return argv.find((a) => a.startsWith(`${PROTOCOL}://`)) ?? null;
}
let pendingDeepLink: string | null = linkIn(process.argv);

const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const link = linkIn(argv);
    showWindow();
    if (link) routeDeepLink(link);
  });
}

app.setAppUserModelId(APP_ID);
// a fixed toast activator, so a reply typed in a notification (or Mark read) reaches the app even
// after the notification has gone to the Action Center (docs/NOTIFICATION-REPLY.md)
if (process.platform === 'win32') { try { app.setToastActivatorCLSID('{5A07BFD7-3DE9-4857-86F4-FECE565521EF}'); } catch { /* older Windows */ } }
registerFileScheme();
if (process.defaultApp && process.argv[1]) {
  app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient(PROTOCOL);
}

const resource = (name: string) => app.isPackaged
  ? path.join(process.resourcesPath, name)
  : path.join(__dirname, '..', 'build', name);
const iconPath = () => resource('icon.png');

function applyTheme(settings: Settings): void {
  nativeTheme.themeSource = settings.theme;
  if (win && isWin) {
    win.setTitleBarOverlay({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#e8f2f3' : '#15191b', height: 44 });
  }
}

function applyLogin(settings: Settings): void {
  if (!app.isPackaged) return; // never register a development build to start at sign-in
  app.setLoginItemSettings({ openAtLogin: settings.startAtLogin, args: ['--hidden'] });
}

/** Conversations popped out into windows of their own, by conversation id. */
const popouts = new Map<string, BrowserWindow>();

function popOut(convId: string, title: string): void {
  if (!/^[0-9A-Za-z_-]{8,40}$/.test(convId)) return;
  const open = popouts.get(convId);
  if (open && !open.isDestroyed()) { open.show(); open.focus(); return; }
  const p = new BrowserWindow({
    width: 560, height: 760, minWidth: 380, minHeight: 420,
    title: `${title.slice(0, 80)} · Dexterity Connect`, icon: iconPath(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#132b2e' : '#f4f9f9',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  p.setMenuBarVisibility(false);
  p.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  p.webContents.on('will-navigate', (e, url) => { if (url.split('#')[0] === p.webContents.getURL().split('#')[0]) return; if (!devUrl || !url.startsWith(devUrl)) e.preventDefault(); });
  guardFrames(p.webContents);
  p.webContents.on('did-finish-load', () => p.webContents.setZoomFactor((controller?.settings.textSize ?? 100) / 100));
  if (devUrl) void p.loadURL(`${devUrl}#popout=${convId}`);
  else void p.loadFile(path.join(__dirname, '..', 'dist-renderer', 'index.html'), { hash: `popout=${convId}` });
  popouts.set(convId, p);
  p.on('closed', () => popouts.delete(convId));
}

function createWindow(startHidden: boolean): void {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 620,
    show: false,
    title: 'Dexterity Connect',
    icon: iconPath(),
    backgroundColor: isWin ? '#00000000' : (nativeTheme.shouldUseDarkColors ? '#132b2e' : '#f4f9f9'),
    ...(isWin ? {
      backgroundMaterial: 'mica' as const,
      titleBarStyle: 'hidden' as const,
      titleBarOverlay: { color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#e8f2f3' : '#15191b', height: 44 },
    } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  win.setMenuBarVisibility(false);

  win.once('ready-to-show', () => { if (!startHidden) win?.show(); });
  // drive letters are read again when the window comes back (at most once a minute: it is cached)
  win.on('focus', () => { win?.flashFrame(false); void drives.get(); });
  win.on('close', (e) => {
    if (!quitting && controller?.settings.closeToTray) {
      e.preventDefault();
      win?.hide();
    }
  });
  // external links open in the browser; the app itself never navigates away
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    // the app may reload itself (switching offices, a new language); it never goes anywhere else
    const here = (u: string) => u.split('#')[0];
    if (here(url) === here(win?.webContents.getURL() ?? '')) return;
    if (!devUrl || !url.startsWith(devUrl)) e.preventDefault();
  });
  guardFrames(win.webContents);

  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(path.join(__dirname, '..', 'dist-renderer', 'index.html'));

  // errors in the window go into the app's log (for diagnostics); never the page's content
  win.webContents.on('console-message', (e: Electron.Event & { level?: string | number; message?: string; sourceId?: string }, level?: number, message?: string, _line?: number, sourceId?: string) => {
    const lv = e.level ?? level;
    if (lv === 'error' || lv === 3) appLog.error('renderer', String(e.message ?? message ?? ''), { source: String(e.sourceId ?? sourceId ?? '').split('/').pop() ?? '' });
  });
  win.webContents.on('render-process-gone', (_e, d) => appLog.error('renderer', 'the window stopped', { reason: d.reason, exitCode: d.exitCode }));
  // a reloaded window takes shares again only once it is signed in and says so
  win.webContents.on('did-start-loading', () => { shareTaker = false; });
  win.webContents.on('did-finish-load', () => {
    win?.webContents.setZoomFactor((controller?.settings.textSize ?? 100) / 100);
    if (pendingDeepLink) { routeDeepLink(pendingDeepLink); pendingDeepLink = null; }
  });
}

function showWindow(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Something to share waits until the signed-in window says it can take it (it may be at sign-in,
// or still starting), so a file sent from Explorer with the app closed is not lost.
let shareTaker = false;
let pendingShare: string | null = null;

function routeDeepLink(url: string): void {
  if (parseShare(url) && (!shareTaker || !win || win.webContents.isLoading())) { pendingShare = url; return; }
  if (!win || win.webContents.isLoading()) { pendingDeepLink = url; return; }
  win.webContents.send('app:deeplink', url);
}

const shownNotifications = new Set<Notification>();
/** A message notification can be answered (a reply box, Windows only) and marked read without opening the app. */
interface NotifyMessage { convId: string; messageId: string; parentId: string | null; reply: boolean; imageId?: string }
/** Message notifications stay answerable from the Action Center: their objects are kept (the newest 50). */
const answerable: Notification[] = [];
/**
 * The latest notification of each conversation. A newer one carries the same tag and replaces it
 * in the Action Center (one per conversation, its title counting what is new); it is taken away
 * only when the conversation is read.
 */
const byConversation = new Map<string, Notification>();
/** A picture shared in a message, from the local file cache (set once signed in). */
let pictureFor: ((fileId: string) => Promise<string>) | null = null;
const PICTURE_WAIT_MS = 2000;
async function picture(fileId: string | undefined): Promise<string | null> {
  if (!fileId || !pictureFor) return null;
  try {
    const p = await Promise.race([pictureFor(fileId), new Promise<null>((r) => setTimeout(() => r(null), PICTURE_WAIT_MS))]);
    if (!p) return null;
    const img = nativeImage.createFromPath(p);
    return img.isEmpty() ? null : p;
  } catch { return null; }
}
/**
 * Notifications waiting for their picture, per conversation: one is dropped if a newer came or the
 * conversation was read meanwhile. An entry lives only while its picture is awaited.
 */
const latestAsked = new Map<string, number>();
let askedSeq = 0;
function notify(title: string, body: string, link?: string, msg?: NotifyMessage, tag?: string): void {
  if (!Notification.isSupported()) return;
  // a single picture shows in the notification, if it arrives quickly (otherwise the words alone)
  if (msg?.imageId) {
    const seq = ++askedSeq;
    latestAsked.set(msg.convId, seq);
    void picture(msg.imageId).then((p) => {
      if (latestAsked.get(msg.convId) !== seq) return;
      latestAsked.delete(msg.convId);
      showNotification(title, body, link, msg, p);
    });
    return;
  }
  // a newer one without a picture: one still waiting for its picture is not shown after it
  if (msg) latestAsked.delete(msg.convId);
  showNotification(title, body, link, msg, null, tag);
}
function showNotification(title: string, body: string, link: string | undefined, msg: NotifyMessage | undefined, pictureAt: string | null, tag?: string): void {
  const onWindows = process.platform === 'win32';
  const n = new Notification({
    title, body, icon: pictureAt ?? iconPath(), silent: false,
    ...(msg && onWindows ? {
      hasReply: msg.reply, replyPlaceholder: 'Reply', actions: [{ type: 'button' as const, text: 'Mark read' }],
      id: `c-${msg.convId}`, groupId: 'messages',
    } : tag && onWindows ? { id: `t-${tag}` } : {}),
  });
  // (a tag is lower case, a conversation's id is not: one map serves both)
  if (msg) byConversation.set(msg.convId, n); else if (tag) byConversation.set(tag, n);
  shownNotifications.add(n); // keep a reference so the click handler survives garbage collection
  n.on('click', () => { showWindow(); if (link) routeDeepLink(link); });
  n.on('close', () => shownNotifications.delete(n));
  if (msg && onWindows) {
    answerable.push(n);
    if (answerable.length > 50) answerable.shift();
    // the window's own send path writes the reply, so an encrypted Direct is sealed as if typed there
    n.on('reply', (e: { reply?: string }, legacy?: string) => {
      const text = String(e?.reply ?? legacy ?? '').trim();
      if (text) win?.webContents.send('app:notifyReply', { convId: msg.convId, messageId: msg.messageId, parentId: msg.parentId, text });
    });
    n.on('action', () => win?.webContents.send('app:notifyRead', { convId: msg.convId, messageId: msg.messageId }));
  }
  n.show();
}

/** The conversation was read (here or on another device): its notification leaves the Action Center. */
function clearNotification(convId: string): void {
  latestAsked.delete(convId);
  const n = byConversation.get(convId);
  if (!n) return;
  byConversation.delete(convId);
  try { n.close(); } catch { /* already gone */ }
}

/** A PNG drawn by the window (BadgeLook); anything else is ignored. */
function pngFrom(dataUrl: unknown): Electron.NativeImage | null {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,') || dataUrl.length > 200_000) return null;
  const img = nativeImage.createFromDataURL(dataUrl);
  return img.isEmpty() ? null : img;
}

/** Taskbar overlay (Windows) / dock badge (macOS) for things that need you. */
let badgeImage: Electron.NativeImage | null = null;
let lastBadgeCount = 0;
/** The tray's words for what needs you (replaces its connection status while there is something). */
let attentionTip = '';
let trayBase: Electron.NativeImage | null = null;
function setBadge(count: number, look?: BadgeLook): void {
  const n = Math.max(0, Math.floor(count));
  const more = n > lastBadgeCount;
  lastBadgeCount = n;
  if (process.platform === 'darwin') { app.dock?.setBadge(n ? String(n > 99 ? '99+' : n) : ''); return; }
  app.setBadgeCount(n);
  if (win && isWin) {
    badgeImage ??= nativeImage.createFromPath(resource('badge.png'));
    // the count drawn by the window (1 to 9, 9+); the plain mark if it could not draw it
    win.setOverlayIcon(n ? pngFrom(look?.overlay) ?? badgeImage : null, n ? `${look?.label ?? n} unread for you` : '');
    // only when something new arrives, not when one of several is read on another device
    if (more && !win.isFocused()) win.flashFrame(true);
  }
  attentionTip = n && typeof look?.tooltip === 'string' ? look.tooltip.slice(0, 127) : '';
  if (tray && !tray.isDestroyed()) {
    trayBase ??= nativeImage.createFromPath(resource('tray.png')).resize({ width: 16, height: 16, quality: 'best' });
    trayMarked ??= markTray(trayBase);
    tray.setImage(n ? trayMarked : trayBase);
    tray.setToolTip(attentionTip || (n ? `Dexterity Connect - ${n} unread` : trayStatusTip));
  }
}
let trayMarked: Electron.NativeImage | null = null;
/** The tray icon with an amber mark in its lower right corner (the app's "needs you" colour), drawn into its pixels. */
function markTray(base: Electron.NativeImage): Electron.NativeImage {
  const { width: w, height: h } = base.getSize();
  if (!w || !h) return base;
  const px = Buffer.from(base.toBitmap()); // BGRA
  const r = Math.max(3, Math.round(w * 0.24)), cx = w - r - 0.5, cy = h - r - 0.5;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d > r + 1) continue;
      const i = (y * w + x) * 4;
      // a dark ring keeps the mark readable on a light or dark taskbar
      const [b, g, rr] = d > r ? [0x00, 0x23, 0x3a] : [0x44, 0xaf, 0xf7];
      px[i] = b; px[i + 1] = g; px[i + 2] = rr; px[i + 3] = 0xff;
    }
  }
  return nativeImage.createFromBitmap(px, { width: w, height: h });
}
/** The tray's tooltip when nothing needs you: the connection status. */
let trayStatusTip = 'Dexterity Connect';

function buildTray(): void {
  const image = nativeImage.createFromPath(resource('tray.png')).resize({ width: 16, height: 16, quality: 'best' });
  tray = new Tray(image);
  trayBase = image;
  if (lastBadgeCount) tray.setImage(trayMarked ??= markTray(image));
  tray.setToolTip('Dexterity Connect');
  const refresh = () => {
    const s = controller?.state();
    const status = !s ? 'Starting…'
      : s.phase === 'ready' ? `Connected to ${s.session?.hub.name ?? 'the hub'}`
      : s.phase === 'pending' ? 'Waiting for approval'
      : s.phase === 'offline' ? 'Hub unreachable — retrying'
      : s.phase === 'welcome' ? 'Not set up yet'
      : 'Connecting…';
    trayStatusTip = `Dexterity Connect — ${status}`;
    // what needs you comes before the connection status while there is something
    tray?.setToolTip(attentionTip || (lastBadgeCount ? `Dexterity Connect - ${lastBadgeCount} unread` : trayStatusTip));
    tray?.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Dexterity Connect', click: showWindow },
      { label: status, enabled: false },
      { label: 'Tell Nib…', enabled: s?.phase === 'ready', click: () => { showWindow(); routeDeepLink(`${PROTOCOL}://nib`); } },
      { label: 'Help me…', enabled: s?.phase === 'ready', click: () => { showWindow(); routeDeepLink(`${PROTOCOL}://help`); } },
      { type: 'separator' },
      {
        label: 'Start when I sign in to Windows', type: 'checkbox', checked: controller?.settings.startAtLogin ?? true,
        click: (item) => { const s2 = controller?.updateSettings({ startAtLogin: item.checked }); if (s2) applyLogin(s2); },
      },
      { type: 'separator' },
      updater?.state.phase === 'ready'
        ? { label: `Restart to update to ${updater.state.available?.version ?? 'the new version'}`, click: () => { updater?.install(true); } }
        : { label: 'Check for updates', enabled: updater?.state.phase !== 'disabled', click: () => { void updater?.check(true); showWindow(); } },
      { type: 'separator' },
      { label: 'Quit', click: () => { quitting = true; app.quit(); } },
    ]));
  };
  refresh();
  controller?.on('state', refresh);
  updater?.on('state', refresh);
  tray.on('click', showWindow);
}

function wireIpc(c: Controller): void {
  drives.onChange((m) => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('drives:changed', m); });
  void drives.get();
  ipcMain.handle('app:getState', () => c.state());
  ipcMain.handle('app:join', (_e, req: JoinRequest) => c.join(req));
  ipcMain.handle('app:clipboard', async () => String(await clipboard.readText()).slice(0, 4000));
  // signing out of an office drops its search index key (the window deletes the index too)
  ipcMain.handle('app:forgetHub', async () => { await dropIndexKey(c.state().session?.hub.id ?? lastHubId).catch(() => {}); c.forgetHub(); });
  ipcMain.handle('app:addOffice', () => c.addOffice());
  ipcMain.handle('app:switchOffice', (_e, id: string) => c.switchOffice(String(id)));
  ipcMain.handle('app:removeOffice', async (_e, id: string) => { await dropIndexKey(String(id)).catch(() => {}); c.removeOffice(String(id)); });
  ipcMain.handle('app:rescan', () => c.rescan());
  ipcMain.handle('app:setSettings', (_e, patch: Partial<Settings>) => {
    const safe: Partial<Settings> = {};
    if (patch.theme === 'system' || patch.theme === 'light' || patch.theme === 'dark') safe.theme = patch.theme;
    if (typeof patch.startAtLogin === 'boolean') safe.startAtLogin = patch.startAtLogin;
    if (typeof patch.closeToTray === 'boolean') safe.closeToTray = patch.closeToTray;
    if (patch.updateChannel === 'stable' || patch.updateChannel === 'beta') safe.updateChannel = patch.updateChannel;
    if (typeof patch.autoDownloadUpdates === 'boolean') safe.autoDownloadUpdates = patch.autoDownloadUpdates;
    if (patch.sound === 'chime' || patch.sound === 'tick' || patch.sound === 'drop' || patch.sound === 'none') safe.sound = patch.sound;
    if (patch.notifyFor === 'all' || patch.notifyFor === 'mentions' || patch.notifyFor === 'none') safe.notifyFor = patch.notifyFor;
    if (typeof patch.showPreviews === 'boolean') safe.showPreviews = patch.showPreviews;
    if (patch.density === 'comfortable' || patch.density === 'compact') safe.density = patch.density;
    if (patch.textSize === 90 || patch.textSize === 100 || patch.textSize === 110 || patch.textSize === 125) safe.textSize = patch.textSize;
    if (patch.timeFormat === 'system' || patch.timeFormat === '12' || patch.timeFormat === '24') safe.timeFormat = patch.timeFormat;
    if (typeof patch.sendTo === 'boolean') safe.sendTo = patch.sendTo;
    if (typeof patch.followWindowsFocus === 'boolean') safe.followWindowsFocus = patch.followWindowsFocus;
    if (patch.remindAfter === 0 || patch.remindAfter === 5 || patch.remindAfter === 15 || patch.remindAfter === 30) safe.remindAfter = patch.remindAfter;
    if (typeof patch.awayList === 'boolean') safe.awayList = patch.awayList;
    for (const k of ['quietFrom', 'quietTo'] as const) {
      const v = patch[k];
      if (v === null || (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v))) safe[k] = v;
    }
    const channelChanged = safe.updateChannel && safe.updateChannel !== c.settings.updateChannel;
    const s = c.updateSettings(safe);
    applyTheme(s);
    applyLogin(s);
    if (safe.sendTo !== undefined) applySendTo(s.sendTo !== false, APP_ID);
    if (safe.followWindowsFocus !== undefined) followWindowsFocus(s.followWindowsFocus === true);
    win?.webContents.setZoomFactor(s.textSize / 100);
    if (channelChanged) void updater?.check(false);
    return s;
  });
  ipcMain.handle('hub:request', async (_e, op: OpName, data: unknown) => {
    try {
      return { ok: true, data: await c.request(op, data as never) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });
  const access = (): HubAccess => {
    const hub = c.hubEndpoint();
    const token = c.state().session?.fileToken;
    if (!hub || !token) throw new Error('Not connected to the office hub.');
    return { ...hub, token, tunnel: c.viaGateway ? (r) => c.http(r) : undefined };
  };
  const wrap = async <T>(fn: () => Promise<T>) => {
    try { return { ok: true, data: await fn() }; } catch (err) { return { ok: false, error: (err as Error).message }; }
  };
  ipcMain.handle('file:upload', (e, uploadId: string, src: UploadSource) => wrap(() => uploadFile(access(), {
    path: typeof src?.path === 'string' ? src.path : undefined,
    data: src?.data instanceof ArrayBuffer ? src.data : undefined,
    name: String(src?.name ?? 'file').slice(0, 200),
    mime: typeof src?.mime === 'string' ? src.mime : undefined,
    convId: typeof src?.convId === 'string' ? src.convId : undefined,
  }, (sent, total) => e.sender.send('file:progress', uploadId, sent, total))));
  // a program or script is never started from a conversation: its folder opens and the window says why (opening.ts)
  const orShown = async (e: Electron.IpcMainInvokeEvent, name: string, open: Promise<Opened>) => { const how = await open; if (how !== 'opened') e.sender.send('file:shown', name, how); };
  ipcMain.handle('file:open', (e, id: string, name: string) => wrap(() => orShown(e, String(name), openFile(access(), String(id), String(name)))));
  // saving reports progress as "save:<id>" on the upload progress channel
  ipcMain.handle('file:save', (e, id: string, name: string) => wrap(() => saveFile(access(), String(id), String(name), (got, total) => e.sender.send('file:progress', `save:${String(id)}`, got, total))));
  // files dropped into a support session (policy assistFiles): saved under Downloads\Dexterity IT\<ticket>
  const ticketFolder = (ref: unknown) => (typeof ref === 'string' && /^T-\d{1,9}$/.test(ref) ? ref : null);
  ipcMain.handle('assist:save-file', (_e, id: unknown, ref: unknown, rel: unknown) => wrap(async () => {
    const segs = typeof rel === 'string' ? safeRelativePath(rel) : null;
    const t = ticketFolder(ref);
    if (typeof id !== 'string' || !/^[0-9A-Z]{26}$/.test(id) || !segs || !t) throw new Error('That file cannot be saved here.');
    return saveSupportFile(access(), id, t, segs);
  }));
  ipcMain.handle('assist:open-folder', async (_e, ref: unknown) => { const t = ticketFolder(ref); if (t) await shell.openPath(supportFolder(t)); });
  ipcMain.handle('e2e:status', (_e, convId: string) => wrap(() => controller!.e2e.status(String(convId))));
  // the file viewer: open a temporary copy in the default app, or save, from bytes or a hub file
  const viewerSource = async (name: string, src: { id?: unknown; data?: unknown }) => {
    if (src?.data instanceof ArrayBuffer || ArrayBuffer.isView(src?.data)) return { data: src.data as ArrayBuffer };
    if (typeof src?.id === 'string' && /^[0-9A-Z]{26}$/.test(src.id)) return { path: await cachedFile(access(), src.id, name) };
    throw new Error('There is nothing to open.');
  };
  ipcMain.handle('file:openCopy', (e, name: string, src: { id?: unknown; data?: unknown }) => wrap(async () => orShown(e, String(name), openTempCopy(String(name), await viewerSource(String(name), src)))));
  // Send by email: the invitation as a draft in the PC's mail program, or a mailto: link
  ipcMain.handle('mail:draft', (_e, name: unknown, eml: unknown) => wrap(async () => openMailDraft(String(name), eml, {
    open: (p) => shell.openPath(p),
    record: readTestHook(process.env.DEXCONNECT_TEST_DRIVES, app.isPackaged) ? (p) => drives.testShell.push({ kind: 'file', path: p }) : null,
  })));
  // Connect Zoho Calendar: the browser signs in, Zoho returns to a short-lived loopback address (zoho.ts)
  ipcMain.handle('zoho:signIn', (_e, authUrl: unknown, state: unknown) => wrap(async () => {
    const test = !app.isPackaged && process.env.DEXCONNECT_TEST_ZOHO_BROWSER === 'fetch';
    const answer = await zohoSignIn(String(authUrl), String(state), test ? fetchLikeBrowser : (u) => shell.openExternal(u), test);
    showWindow();
    return answer;
  }));
  ipcMain.handle('mail:to', (_e, url: unknown) => wrap(async () => { if (!mailtoOk(url)) throw new Error('That is not a mail link.'); await shell.openExternal(url); }));
  ipcMain.handle('file:saveCopy', (_e, name: string, src: { id?: unknown; data?: unknown }) => wrap(async () => saveBytes(String(name), await viewerSource(String(name), src))));
  // the key of this office's on-device search index (sealed by the system's secure storage)
  ipcMain.handle('search:key', (_e, scope: string) => wrap(() => indexKey(String(scope))));
  ipcMain.handle('search:dropKey', (_e, scope: string) => wrap(() => dropIndexKey(String(scope))));
  ipcMain.handle('tools:installed', () => installedTools());
  ipcMain.handle('window:popout', (_e, convId: string, title: string) => { popOut(String(convId), String(title ?? '')); });
  ipcMain.handle('window:main', (_e, convId: string) => { showWindow(); if (typeof convId === 'string') win?.webContents.send('app:deeplink', `${PROTOCOL}://conversation/${convId}`); });
  ipcMain.handle('tools:open', (_e, url: string) => wrap(async () => {
    if (String(url).startsWith('dexconnect://')) { routeDeepLink(String(url)); return; }
    await openToolLink(String(url));
  }));
  // Open folder on a link card: a share or drive folder that exists, never a file or program,
  // through whichever form of the path works on this PC (as written, UNC, or this PC's letter)
  ipcMain.handle('shell:openFolder', (_e, p: unknown) => wrap(() => drives.openFolder(p)));
  // Open on a share path's card: drawings, sheets and documents only, never programs or scripts
  ipcMain.handle('shell:openSharePath', (_e, p: unknown) => wrap(() => drives.openFile(p)));
  // this PC's drive letters (Preferences → Your network drives; share paths in messages)
  ipcMain.handle('drives:get', (_e, force: unknown) => wrap(() => drives.get(force === true)));
  ipcMain.handle('drives:check', (_e, p: unknown) => wrap(() => drives.check(p)));
  ipcMain.handle('drives:list', (_e, p: unknown) => wrap(() => drives.list(p)));
  ipcMain.handle('file:stat', (_e, p: string) => wrap(async () => {
    const full = path.resolve(String(p));
    const st = await fs.promises.stat(full);
    return { name: path.basename(full) || full, size: st.size, isFile: st.isFile(), isDir: st.isDirectory() };
  }));
  // the signed-in window takes what was shared before it was ready, and says when it stops listening
  ipcMain.handle('app:takeShare', (_e, on: unknown) => {
    shareTaker = on === true;
    if (!shareTaker) return null;
    const u = pendingShare;
    pendingShare = null;
    return u;
  });
  ipcMain.handle('app:windowsFocus', () => windowsFocus);
  ipcMain.on('slate:available', (e) => { e.returnValue = !!slateExe(); });
  ipcMain.handle('slate:edit', (_e, noteId: string, title: string, body: string) => wrap(() => editInSlate(String(noteId), String(title), String(body), (id, text) => win?.webContents.send('slate:changed', id, text))));
  ipcMain.handle('slate:open', (_e, id: string, name: string) => wrap(async () => {
    const exe = slateExe();
    if (!exe) throw new Error('Slate is not installed on this PC.');
    const p = await cachedFile(access(), String(id), String(name));
    spawn(exe, [p], { detached: true, stdio: 'ignore' }).unref();
  }));
  // screen sharing: the UI shows its own picker, then getDisplayMedia() gets the chosen source
  let chosenScreen: string | null = null;
  ipcMain.handle('screen:list', async () => {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: false });
    return sources.filter((s) => !/Dexterity Connect/.test(s.name)).map((s) => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.toDataURL() }));
  });
  ipcMain.handle('screen:choose', (_e, id: string) => { chosenScreen = typeof id === 'string' ? id : null; });
  session.defaultSession.setDisplayMediaRequestHandler((req, callback) => {
    void desktopCapturer.getSources({ types: ['screen', 'window'] }).then((sources) => {
      const pick = sources.find((s) => s.id === chosenScreen) ?? sources.find((s) => s.id.startsWith('screen:'));
      chosenScreen = null;
      // the computer's own sound, when asked for (Windows can capture it)
      if (pick) callback({ video: pick, ...(req.audioRequested && process.platform === 'win32' ? { audio: 'loopback' as const } : {}) });
      else callback({});
    });
  });
  // reports exported from the app (timesheets, attendance): ask where, starting in Downloads
  session.defaultSession.on('will-download', (_e, item) => {
    item.setSaveDialogOptions({ title: 'Save', defaultPath: path.join(app.getPath('downloads'), item.getFilename()) });
  });
  // camera, microphone, screen capture and full screen (the Elevated control viewer) are allowed for the app itself only
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
    const own = wc.getURL().startsWith('file://') || (!!devUrl && wc.getURL().startsWith(devUrl));
    cb(own && ['media', 'display-capture', 'fullscreen', 'notifications', 'clipboard-sanitized-write'].includes(permission));
  });
  ipcMain.handle('update:check', () => updater?.check(true));
  ipcMain.handle('update:download', () => updater?.download());
  ipcMain.handle('update:install', () => { updater?.install(true); });
  ipcMain.handle('update:dismissWhatsNew', () => updater?.dismissWhatsNew());
  ipcMain.on('app:notify', (_e, title: unknown, body: unknown, link: unknown, msg: unknown, tag: unknown) => {
    if (typeof title === 'string' && typeof body === 'string') {
      const m = msg as Partial<NotifyMessage> | null | undefined;
      const message = m && typeof m.convId === 'string' && /^[0-9A-Za-z_-]{1,40}$/.test(m.convId) && typeof m.messageId === 'string'
        ? {
          convId: m.convId, messageId: m.messageId, parentId: typeof m.parentId === 'string' ? m.parentId : null, reply: m.reply === true,
          ...(typeof m.imageId === 'string' && /^[0-9A-Z]{26}$/.test(m.imageId) ? { imageId: m.imageId } : {}),
        }
        : undefined;
      notify(title.slice(0, 120), body.slice(0, 400), typeof link === 'string' && link.startsWith(`${PROTOCOL}://`) ? link : undefined, message, typeof tag === 'string' && /^[a-z]{1,20}$/.test(tag) ? tag : undefined);
    }
  });
  ipcMain.on('app:notifyClear', (_e, convId: unknown) => { if (typeof convId === 'string') clearNotification(convId); });
  ipcMain.on('app:flash', () => { if (win && !win.isFocused()) win.flashFrame(true); });
  ipcMain.on('app:badge', (_e, count: unknown, look: unknown) => {
    if (typeof count !== 'number') return;
    const l = look && typeof look === 'object' ? look as Partial<BadgeLook> : undefined;
    setBadge(count, l ? { overlay: typeof l.overlay === 'string' ? l.overlay : undefined, tooltip: typeof l.tooltip === 'string' ? l.tooltip : undefined, label: typeof l.label === 'string' ? l.label.slice(0, 4) : undefined } : undefined);
  });
  // a picture in a message notification: the same cache entry the window's dexfile: images use
  pictureFor = (id) => cachedFile(access(), id, 'image');

  c.on('state', (s) => { win?.webContents.send('app:state', s); for (const p of popouts.values()) p.webContents.send('app:state', s); });
  c.on('hub-event', (name: string, data: unknown) => {
    if (modelPc?.event(name, data)) return;
    win?.webContents.send('hub:event', name, data);
    for (const p of popouts.values()) p.webContents.send('hub:event', name, data);
    if (name === 'admin.pending' && !win?.isFocused()) {
      const d = data as { displayName: string; hostname: string };
      notify('New device waiting for approval', `${d.displayName} wants to join from ${d.hostname}.`);
    }
  });
}

// Follow Windows focus (docs/WINDOWS-FOCUS.md): on, off, or null while not followed or Windows will not say.
let windowsFocus: boolean | null = null;
let stopFocus: (() => void) | null = null;
function followWindowsFocus(on: boolean): void {
  if (process.platform !== 'win32') return;
  const tell = (v: boolean | null) => { if (v !== windowsFocus) { windowsFocus = v; win?.webContents.send('app:windowsFocus', v); } };
  if (on && !stopFocus) stopFocus = watchWindowsFocus((p) => tell(focusOn(p)));
  if (!on && stopFocus) {
    stopFocus();
    stopFocus = null;
    // turning it off ends the focus status this set
    if (windowsFocus) tell(false);
    tell(null);
  }
}

app.on('before-quit', () => {
  stopFocus?.();
  stopWatching();
  quitting = true;
  updater?.installOnQuit();
  updater?.stop();
  modelPc?.stop();
  controller?.stop();
});
app.on('window-all-closed', () => { /* stay in the tray */ });
app.on('open-url', (e, url) => { e.preventDefault(); showWindow(); routeDeepLink(url); });

void app.whenReady().then(async () => {
  appLog.toFile(path.join(app.getPath('userData'), 'logs', 'connect.log'));
  process.on('uncaughtExceptionMonitor', (err) => appLog.error('main', err.message, { name: err.name }));
  const config = loadConfig();
  let identity: ReturnType<typeof loadIdentity>;
  let encKeys: ReturnType<typeof loadEncKeys>;
  try {
    identity = loadIdentity();
    encKeys = loadEncKeys();
  } catch (err) {
    // the keys exist but the system cannot unseal them right now: never replace them with new ones
    dialog.showErrorBox('Dexterity Connect cannot start yet', (err as Error).message);
    quitting = true;
    app.quit();
    return;
  }
  const account = await detectAccount();
  // Development only: simulate several colleagues on one machine ("username|Display Name").
  const devAccount = !app.isPackaged ? process.env.DEXCONNECT_DEV_ACCOUNT : undefined;
  if (devAccount) {
    const [username, displayName] = devAccount.split('|');
    Object.assign(account, { username, displayName: displayName || username, hostname: `${username.toUpperCase()}-PC` });
  }
  // "What's new" after relaunching into a newer version
  const version = app.getVersion();
  const justUpdated = config.lastRunVersion && config.lastRunVersion !== version && config.pendingNotes?.version === version
    ? config.pendingNotes : null;
  if (config.lastRunVersion !== version || config.pendingNotes) {
    config.lastRunVersion = version;
    config.pendingNotes = null;
    saveConfig(config);
  }

  const devUpdates = !app.isPackaged && process.env.DEXCONNECT_UPDATER_DEV === '1';
  updater = new Updater({
    version,
    enabled: app.isPackaged || devUpdates,
    downloadDir: path.join(app.getPath('userData'), 'updates'),
    channel: () => config.settings.updateChannel,
    autoDownload: () => config.settings.autoDownloadUpdates,
    // the hub's mirror on the office network, or through the gateway outside it (a network that
    // blocks GitHub still gets updates from the office), alongside the public feed and its mirror
    hub: () => (controller?.viaGateway ? null : controller?.hubEndpoint() ?? null),
    tunnel: () => (controller?.viaGateway ? (r) => controller!.http(r) : null),
    feedBase: devUpdates ? process.env.DEXCONNECT_FEED_BASE : undefined,
    mirrorBase: devUpdates ? process.env.DEXCONNECT_MIRROR_BASE : undefined,
    log: (msg, extra) => appLog.info('update', msg, extra),
    platformOverride: devUpdates ? (process.env.DEXCONNECT_UPDATER_PLATFORM as never) || undefined : undefined,
    allowHttp: devUpdates,
    // an installed app trusts the built-in keys only; a development run may be given a test feed's key
    trustedKeys: devUpdates && process.env.DEXCONNECT_UPDATE_KEY ? [process.env.DEXCONNECT_UPDATE_KEY] : undefined,
    beforeInstall: (v, notes) => { config.pendingNotes = { version: v, notes }; saveConfig(config); },
    quit: () => {
      quitting = true;
      if (controller) { app.quit(); return; }
      // at start-up nothing is open yet: say why, give the notification time to show, and leave at
      // once (an ordinary quit took 12 s here, and the setup cannot replace files still in use)
      notify('Updating Dexterity Connect', 'It opens by itself in about a minute.');
      setTimeout(() => app.exit(0), 1500);
    },
  }, justUpdated ?? null);
  // an update an earlier run downloaded goes in now, before anything opens; not when the app was
  // started for something (a meeting link, Send to), which must not wait for a setup, and never by
  // a second copy, whose setup would close the one in use
  const declined = process.argv.includes('--update-declined');
  if (firstInstance && updater.resume({ installNow: !pendingDeepLink && !declined, declined })) return;

  controller = new Controller(account, identity, config, { platform: process.platform, version, update: () => updater!.state }, encKeys);
  // files in end-to-end encrypted Direct messages: encrypted before upload, decrypted after download
  useEncryption({ plan: (convId, file) => controller!.e2e.planUpload(convId, file), decrypt: (id) => controller!.e2e.downloadTransform(id) });
  // hub-off fallback: Direct messages straight between PCs on the office network
  const peers = new PeerNet({ e2e: controller.e2e, deviceId: identity.deviceId, sign: (p) => signWith(identity, p), dataDir: app.getPath('userData') });
  void peers.start().then(() => controller!.usePeers(peers)).catch(() => { /* no network: the hub path still works */ });
  app.on('before-quit', () => peers.stop());
  updater.on('state', () => controller?.push());
  updater.on('ready', (v: string, mandatory: boolean) => {
    if (!win?.isFocused()) notify(mandatory ? 'Required update ready' : 'Update ready', `Dexterity Connect ${v} is ready. Restart to install it.`);
  });
  modelPc = modelPcHost({ request: (op, data) => controller!.request(op, data), dataDir: app.getPath('userData'), log: (level, msg, extra) => appLog.write(level, 'model', msg, extra) });
  controller.on('hub-ready', () => {
    void modelPc?.hello();
    const last = updater?.state.lastCheck ?? 0;
    if (Date.now() - last > 30 * 60 * 1000) void updater?.check(false);
  });
  wireIpc(controller);
  // speech to text on this PC (meeting transcripts, voice notes, dictation)
  // a model the hub holds is taken on the office network only: through the internet gateway it would be 1.2 GB over a relay
  const speech = wireSpeech(() => (controller?.viaGateway ? null : controller?.hubEndpoint() ?? null));
  // what happened on this PC, for "Send diagnostics" (no message content is ever logged)
  appLog.info('main', 'app started', { version, platform: process.platform, packaged: app.isPackaged });
  let lastPhase = '';
  controller.on('state', (s: { phase: string; via?: string; error: string | null; session?: { hub: { id: string } } | null }) => {
    if (s.session?.hub.id) lastHubId = s.session.hub.id;
    // removed (or declined) by an administrator: this device's search index goes with it
    if (s.phase === 'rejected' && lastPhase !== 'rejected' && lastHubId) void dropIndexKey(lastHubId).catch(() => {});
    if (s.phase === lastPhase) return;
    // connected: a minute later (start-up is over by then), take the hub's speech model if this PC does not have it
    if (s.phase === 'ready') setTimeout(() => void speech.background(), Number(process.env.DEX_SPEECH_FETCH_MS) || 60_000).unref();
    const was = lastPhase;
    lastPhase = s.phase;
    appLog.write(s.phase === 'offline' || s.phase === 'rejected' || s.phase === 'mismatch' ? 'warn' : 'info', 'hub', `connection: ${s.phase}`, { via: s.via ?? '', error: s.error ?? '' });
    // a support session cannot be audited without the hub: whatever was shared stops
    if (was === 'ready' && s.phase !== 'ready') { assist.stopAll('the hub connection was lost'); win?.webContents.send('assist:stop', 'session'); }
  });
  controller.on('warning', (err: Error) => appLog.warn('hub', err.message));
  let lastUpdate = '';
  updater.on('state', () => {
    const u = updater!.state;
    if (u.phase === lastUpdate) return;
    lastUpdate = u.phase;
    appLog.write(u.phase === 'error' ? 'warn' : 'info', 'update', `update: ${u.phase}`, { version: u.available?.version ?? '', error: u.error ?? '' });
  });
  const assist = wireAssist({
    win: () => win,
    load: (w, hash) => { if (devUrl) void w.loadURL(`${devUrl}#${hash}`); else void w.loadFile(path.join(__dirname, '..', 'dist-renderer', 'index.html'), { hash }); },
    preload: path.join(__dirname, 'preload.cjs'),
    version,
    channel: () => config.settings.updateChannel,
    hub: () => {
      const s = controller!.state();
      const ep = controller!.hubEndpoint();
      return {
        address: ep ? `${ep.host}:${ep.port}` : null,
        route: s.phase !== 'ready' ? 'not connected' : controller!.viaGateway ? 'internet gateway' : 'office network',
        gateway: s.hub?.gateway ? (() => { try { return new URL(s.hub!.gateway!).host; } catch { return null; } })() : null,
      };
    },
    ping: async () => { await controller!.request('ping'); },
    iceUrls: async () => (await controller!.request('room.ice')).iceServers.flatMap((x) => [x.urls].flat()),
  });
  wireSupportService({
    endpoint: () => { const ep = controller?.viaGateway ? null : controller?.hubEndpoint() ?? null; return ep ? { ...ep, name: controller?.state().hub?.name ?? null } : null; },
    win: () => win,
    fromMain: (e) => !!win && e.sender.id === win.webContents.id,
    log: (level, msg, extra) => appLog.write(level, 'assist', msg, extra),
  });
  // Ctrl+Alt+D from anywhere in Windows brings Dexterity Connect forward (or hides it again)
  try {
    globalShortcut.register('CommandOrControl+Alt+D', () => {
      if (win && win.isVisible() && win.isFocused()) win.hide(); else showWindow();
    });
  } catch { /* another app owns the combination */ }
  // Ctrl+Alt+N from anywhere: Nib's box, ready to type (docs/NIB.md)
  try {
    globalShortcut.register('CommandOrControl+Alt+N', () => { showWindow(); routeDeepLink(`${PROTOCOL}://nib`); });
  } catch { /* another app owns the combination */ }
  app.on('will-quit', () => globalShortcut.unregisterAll());
  handleFileScheme(() => {
    const hub = controller?.hubEndpoint();
    const token = controller?.state().session?.fileToken;
    return hub && token ? { ...hub, token, tunnel: controller!.viaGateway ? (r) => controller!.http(r) : undefined } : null;
  });
  handleMiniAppScheme((op, data) => controller!.request(op, data));
  void pruneCache();
  void pruneTempCopies();
  void pruneMailDrafts();
  applyLogin(config.settings);
  applySendTo(config.settings.sendTo !== false, APP_ID);
  nativeTheme.themeSource = config.settings.theme;
  nativeTheme.on('updated', () => applyTheme(controller!.settings));

  createWindow(process.argv.includes('--hidden'));
  // a reloaded window has forgotten what it shared: stop sharing and control
  win?.webContents.on('did-start-navigation', (e: Electron.Event & { isSameDocument?: boolean; isMainFrame?: boolean }, _url?: string, inPlace?: boolean, mainFrame?: boolean) => {
    if ((e.isMainFrame ?? mainFrame) && !(e.isSameDocument ?? inPlace)) assist.stopAll('the window reloaded');
  });
  buildTray();
  controller.start();
  updater.start();

  // away after 10 minutes without input, or while the screen is locked
  let locked = false;
  const checkIdle = () => controller?.setIdle(locked || powerMonitor.getSystemIdleTime() >= 600);
  setInterval(checkIdle, 30_000);
  powerMonitor.on('lock-screen', () => { locked = true; checkIdle(); });
  powerMonitor.on('unlock-screen', () => { locked = false; checkIdle(); });
  powerMonitor.on('suspend', () => { locked = true; checkIdle(); });
  powerMonitor.on('resume', () => { locked = false; checkIdle(); });
  followWindowsFocus(config.settings.followWindowsFocus === true);
});
