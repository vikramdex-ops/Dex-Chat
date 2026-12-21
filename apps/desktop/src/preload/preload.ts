// Sandboxed preload: exposes a narrow, typed API to the UI.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DexBridge } from '../shared/bridge.ts';

function subscribe<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, ...args: unknown[]) => cb(...(args as T));
  ipcRenderer.on(channel, listener);
  return () => { ipcRenderer.removeListener(channel, listener); };
}

async function unwrap<T>(p: Promise<{ ok: boolean; data?: T; error?: string }>): Promise<T> {
  const r = await p;
  if (!r.ok) throw new Error(r.error);
  return r.data as T;
}

const bridge: DexBridge = {
  getState: () => ipcRenderer.invoke('app:getState'),
  popOut: (convId: string, title: string) => ipcRenderer.invoke('window:popout', convId, title),
  showMain: (convId?: string) => ipcRenderer.invoke('window:main', convId),
  onState: (cb) => subscribe('app:state', cb),
  onHubEvent: (cb) => subscribe('hub:event', cb),
  onDeepLink: (cb) => subscribe('app:deeplink', cb),
  join: (req) => ipcRenderer.invoke('app:join', req),
  readClipboard: () => ipcRenderer.invoke('app:clipboard'),
  addOffice: () => ipcRenderer.invoke('app:addOffice'),
  switchOffice: (id) => ipcRenderer.invoke('app:switchOffice', id),
  removeOffice: (id) => ipcRenderer.invoke('app:removeOffice', id),
  forgetHub: () => ipcRenderer.invoke('app:forgetHub'),
  rescan: () => ipcRenderer.invoke('app:rescan'),
  request: async (op, data) => {
    const r = await ipcRenderer.invoke('hub:request', op, data) as { ok: boolean; data?: unknown; error?: string };
    if (!r.ok) throw new Error(r.error);
    return r.data as never;
  },
  setSettings: (patch) => ipcRenderer.invoke('app:setSettings', patch),
  notify: (title, body, link, msg, tag) => ipcRenderer.send('app:notify', title, body, link, msg, tag),
  onNotifyReply: (cb) => subscribe('app:notifyReply', cb),
  onNotifyRead: (cb) => subscribe('app:notifyRead', cb),
  notifyClear: (convId) => ipcRenderer.send('app:notifyClear', convId),
  flash: () => ipcRenderer.send('app:flash'),
  setBadge: (count, look) => ipcRenderer.send('app:badge', count, look),
  uploadFile: (uploadId, src) => unwrap(ipcRenderer.invoke('file:upload', uploadId, src)),
  onUploadProgress: (cb) => subscribe('file:progress', cb),
  pathForFile: (file) => webUtils.getPathForFile(file),
  openFile: (id, name) => unwrap(ipcRenderer.invoke('file:open', id, name)),
  onShownInFolder: (cb) => subscribe('file:shown', cb),
  saveFile: (id, name) => unwrap(ipcRenderer.invoke('file:save', id, name)),
  openCopy: (name, src) => unwrap(ipcRenderer.invoke('file:openCopy', name, src)),
  saveCopy: (name, src) => unwrap(ipcRenderer.invoke('file:saveCopy', name, src)),
  openMailDraft: (name, eml) => unwrap(ipcRenderer.invoke('mail:draft', name, eml)),
  openMailto: (url) => unwrap(ipcRenderer.invoke('mail:to', url)),
  zohoSignIn: (authUrl, state) => unwrap(ipcRenderer.invoke('zoho:signIn', authUrl, state)),
  searchIndexKey: (scope) => unwrap(ipcRenderer.invoke('search:key', scope)),
  dropSearchIndexKey: (scope) => unwrap(ipcRenderer.invoke('search:dropKey', scope)),
  editInSlate: (noteId, title, body) => unwrap(ipcRenderer.invoke('slate:edit', noteId, title, body)),
  onSlateChange: (cb) => subscribe('slate:changed', cb),
  openInSlate: (id, name) => unwrap(ipcRenderer.invoke('slate:open', id, name)),
  hasSlate: ipcRenderer.sendSync('slate:available') === true,
  e2eStatus: (convId) => unwrap(ipcRenderer.invoke('e2e:status', convId)),
  statFile: (p) => unwrap(ipcRenderer.invoke('file:stat', p)),
  takeShare: (on) => ipcRenderer.invoke('app:takeShare', on),
  windowsFocus: () => ipcRenderer.invoke('app:windowsFocus'),
  onWindowsFocus: (cb) => subscribe('app:windowsFocus', cb),
  installedTools: () => ipcRenderer.invoke('tools:installed'),
  openLink: (url) => unwrap(ipcRenderer.invoke('tools:open', url)),
  openFolder: (p) => unwrap(ipcRenderer.invoke('shell:openFolder', p)),
  openSharePath: (p) => unwrap(ipcRenderer.invoke('shell:openSharePath', p)),
  driveMap: (force) => unwrap(ipcRenderer.invoke('drives:get', force === true)),
  onDriveMap: (cb) => subscribe('drives:changed', cb),
  checkPath: (p) => unwrap(ipcRenderer.invoke('drives:check', p)),
  listFolder: (p) => unwrap(ipcRenderer.invoke('drives:list', p)),
  listScreens: () => ipcRenderer.invoke('screen:list'),
  chooseScreen: (id) => ipcRenderer.invoke('screen:choose', id),
  supportService: {
    status: () => ipcRenderer.invoke('support:status'),
    install: () => ipcRenderer.invoke('support:install'),
    uninstall: () => ipcRenderer.invoke('support:uninstall'),
  },
  assist: {
    caps: () => ipcRenderer.invoke('assist:caps'),
    consent: (c) => ipcRenderer.invoke('assist:consent', c),
    input: (msg, from) => ipcRenderer.send('assist:input', msg, from),
    primaryScreen: () => ipcRenderer.invoke('assist:primary'),
    privacy: (state) => ipcRenderer.invoke('assist:privacy', state),
    clipboard: (text) => ipcRenderer.invoke('assist:clipboard', text),
    saveDropped: (fileId, ref, path) => unwrap(ipcRenderer.invoke('assist:save-file', fileId, ref, path)),
    openDropped: (ref) => ipcRenderer.invoke('assist:open-folder', ref),
    onStop: (cb) => subscribe('assist:stop', cb),
    diagnostics: (errors) => ipcRenderer.invoke('assist:diagnostics', errors),
    screenshot: () => ipcRenderer.invoke('assist:screenshot'),
    pointers: (state) => ipcRenderer.send('assist:pointers', state),
    pointer: (msg) => ipcRenderer.send('assist:pointer', msg),
  },
  overlay: {
    onState: (cb) => subscribe('overlay:state', cb),
    ready: () => ipcRenderer.send('overlay:ready'),
    action: (a) => ipcRenderer.send('overlay:action', a),
  },
  speech: {
    state: () => ipcRenderer.invoke('speech:state'),
    onState: (cb) => subscribe('speech:state', cb),
    ensure: () => unwrap(ipcRenderer.invoke('speech:ensure')),
    choose: (id) => unwrap(ipcRenderer.invoke('speech:choose', id)),
    remove: (id) => unwrap(ipcRenderer.invoke('speech:remove', id)),
    setWords: (vocabulary, language) => unwrap(ipcRenderer.invoke('speech:words', vocabulary, language)),
    transcribe: (pcm, sure) => unwrap(ipcRenderer.invoke('speech:transcribe', pcm, sure === true)),
  },
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  dismissWhatsNew: () => ipcRenderer.invoke('update:dismissWhatsNew'),
};

contextBridge.exposeInMainWorld('dex', bridge);
