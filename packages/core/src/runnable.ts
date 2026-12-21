// Files that Windows (or a design program) runs instead of showing: programs, scripts, installers,
// shortcuts, disk images, and code that AutoCAD, MicroStation or Excel loads. Dexterity Connect never
// starts one from a conversation: it shows the file in its folder instead. The desktop app's main
// process decides (apps/desktop/src/main/opening.ts); the window uses the same list for the button's words.
//
// This is not the office's list of blocked uploads (Control room ▸ Policies): these files may still be sent.

const RUNNABLE = new Set([
  // programs, installers and system parts
  'exe com scr pif cpl msi msp mst msu msix msixbundle appx appxbundle appinstaller application appref-ms gadget xbap dll ocx sys drv ax vsix',
  // command and script files
  'bat cmd ps1 ps2 ps1xml ps2xml psc1 psc2 psm1 psd1 pssc psrc cdxml msh msh1 msh2 mshxml msh1xml msh2xml',
  'vb vbs vbe vbp vbscript bas js jse jsx mjs cjs ws wsf wsh wsc sct hta ahk au3 a3x',
  'py pyw pyc pyo pyz pyzw pyd pl rb rbw tcl lua fxp swf jar jnlp class',
  // shortcuts and files that send Windows somewhere else
  'lnk url website scf shb shs library-ms search-ms searchconnector-ms settingcontent-ms osdx rdp theme themepack deskthemepack',
  // what Windows itself installs or sets up at a double-click (from an office PC's file associations): provisioning,
  // app content, sandboxes, Linux systems, languages, printers, connections, remote help, certificates, themes
  'ppkg appcontent-ms wsb wsl mlc webpnp printerexport wcx pbk msrcincident pfx p12 msstyles accountpicture-ms ms-windows-store-license imesx dctx dctxc isu xaml',
  // settings (.key opens in the registry editor, .prf and .rat in Internet Options), help and troubleshooting packages
  'reg key prf rat inf ins isp chm hlp msc diagcab diagcfg diagpkg',
  // disk images: Windows mounts them, and what is inside is not marked as coming from elsewhere everywhere
  'iso img vhd vhdx',
  // Office add-ins, wizards and form templates, compiled Access databases, Access shortcuts, and data connections
  'vsto xll xla xlam wll wiz ppa ppam pwz xsn ade adp mde accde accda accdu accdc accdw mda mdz maf mag mam maq mar mas mat mau mav maw iqy oqy dqy rqy odc',
  // code that AutoCAD and MicroStation load (scr, an AutoCAD script, is a Windows program too: above)
  'lsp fas vlx mnl arx crx dbx dvb actm mvba ma',
  // Android, macOS and Linux
  'apk apks xapk apkm sh bash zsh csh ksh command tool terminal workflow scpt scptd applescript app pkg dmg desktop run appimage deb rpm',
].join(' ').split(' '));

/** Documents that still open, but whose macros Office holds back only when the file carries the mark that it came from elsewhere. */
const MACROS = new Set('docm dotm doc dot xlsm xlsb xltm xls xlt xlm xlw pptm potm ppsm sldm ppt pot pps mdb accdb accdr accdt vsdm vstm vssm vsd pub'.split(' '));

/** Every ending that is shown in its folder instead of opened. */
export const RUNNABLE_TYPES: readonly string[] = [...RUNNABLE].sort();

const bare = (name: string) => (name.replace(/[\p{Cc}\p{Cf}]/gu, '').split(/[\\/]/).pop() ?? '').replace(/[\s.]+$/u, '');
const GUID = /\{[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\}$/i;

/** The ending Windows goes by: the last one, without the spaces, dots and invisible characters that can hide it. */
export function realExtension(name: string): string {
  const base = bare(name);
  const dot = base.lastIndexOf('.');
  return dot < 0 ? '' : base.slice(dot + 1).trim().toLowerCase();
}

/**
 * Does opening this file run something? Goes by the real last ending (`drawing.pdf.exe`, `SETUP.EXE . `), whatever
 * the name is made to look like. With a colon (an alternate data stream) every part counts. A name that ends in a
 * {GUID} opens as whatever Windows has registered under it, and Explorer does not show the GUID.
 */
export function runsWhenOpened(name: string): boolean {
  return name.split(':').some((part) => RUNNABLE.has(realExtension(part)) || GUID.test(bare(part)));
}

/** Can this document hold macros? (It still opens, once it is marked as received: opening.ts.) */
export const holdsMacros = (name: string): boolean => MACROS.has(realExtension(name));

const plain = (name: string) => name.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '');
/** What the person is told when such a file is shown in its folder. */
export const shownNotOpened = (name: string): string =>
  `${plain(name)} is shown in its folder. Files of this kind can run on your PC, so Dexterity Connect does not open them.`;

/** The same, for a document with macros that this PC could not mark as received. */
export const shownUnmarked = (name: string): string =>
  `${plain(name)} is shown in its folder. It can hold macros, and this PC could not mark it as received from someone else, so Dexterity Connect does not open it.`;
