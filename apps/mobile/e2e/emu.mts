// Drive the phone app on an Android emulator (or a phone with USB debugging) from Node: its
// WebView over the DevTools socket (debug builds only, MainActivity), and the device over adb.
//
//   node apps/mobile/e2e/emu.mts text                 the screen's text
//   node apps/mobile/e2e/emu.mts eval "<js>"          run in the page, print the result
//   node apps/mobile/e2e/emu.mts shot <name>          a device screenshot (status bar and all) to e2e/out/<name>.png
//   node apps/mobile/e2e/emu.mts click "<selector>"   a Playwright click (CSS, text=, role=)
//   node apps/mobile/e2e/emu.mts fill "<selector>" "<text>"
//   node apps/mobile/e2e/emu.mts key <keycode>        adb keyevent (BACK, HOME, ...)
//
// EMU_SERIAL picks the device (default: the first emulator adb lists).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import pw from 'playwright-core';

export const PKG = 'in.co.dexteritydesign.connect';
export const OUT = path.join(import.meta.dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });

export function serial(): string {
  if (process.env.EMU_SERIAL) return process.env.EMU_SERIAL;
  const list = execFileSync('adb', ['devices'], { encoding: 'utf8' }).split('\n').slice(1).map((l) => l.split('\t')).filter((p) => p[1]?.trim() === 'device').map((p) => p[0]);
  if (!list.length) throw new Error('No device: start the emulator first.');
  return list[list.length - 1];
}

export const adb = (...args: string[]): string => execFileSync('adb', ['-s', serial(), ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The app's WebView page (Playwright's Android support: adb and the WebView's DevTools socket). */
export async function connect(timeoutMs = 30000): Promise<{ page: pw.Page; close: () => Promise<void> }> {
  const devices = await pw._android.devices({ omitDriverInstall: true });
  const device = devices.find((d) => d.serial() === serial());
  if (!device) throw new Error(`adb does not list ${serial()}.`);
  for (const d of devices) if (d !== device) d.close();
  const view = await device.webView({ pkg: PKG }, { timeout: timeoutMs });
  const page = await view.page();
  return { page, close: async () => { await device.close(); } };
}

/** A screenshot of the whole device screen (what a person sees, system bars included). */
export function shot(name: string): string {
  const file = path.join(OUT, `${name}.png`);
  fs.writeFileSync(file, execFileSync('adb', ['-s', serial(), 'exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 }));
  return file;
}

/** Where the WebView sits on the screen, in device pixels (below the status bar). */
let viewTop: number | undefined;
/** Where the WebView starts on the screen, in device pixels. uiautomator gives up while the screen animates, so it is tried a few times and kept. */
export function webViewTop(): number {
  if (viewTop !== undefined) return viewTop;
  for (let i = 0; i < 5; i++) {
    try {
      adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml');
      const m = adb('shell', 'cat', '/sdcard/ui.xml').match(/class="android\.webkit\.WebView"[^>]*bounds="\[(\d+),(\d+)\]/);
      if (m) return (viewTop = Number(m[2]));
    } catch { /* not idle yet */ }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  }
  throw new Error('uiautomator could not find the WebView');
}

/** A real finger tap (through Android's input, so the keyboard opens) at a point of the page, in CSS pixels. */
export async function tap(page: pw.Page, x: number, y: number): Promise<void> {
  const dpr = await page.evaluate(() => devicePixelRatio);
  adb('shell', 'input', 'tap', String(Math.round(x * dpr)), String(Math.round(y * dpr) + webViewTop()));
}

export function launch(clear = false): void {
  if (clear) adb('shell', 'pm', 'clear', PKG);
  adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
}

if (import.meta.main) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === 'shot') { console.log(shot(a ?? 'screen')); process.exit(0); }
  if (cmd === 'key') { adb('shell', 'input', 'keyevent', /^\d+$/.test(a) ? a : `KEYCODE_${a}`); process.exit(0); }
  if (cmd === 'launch') { launch(a === 'clear'); process.exit(0); }
  const { page, close } = await connect();
  try {
    if (cmd === 'join') {
      // join the emulator hub (emuhub.mts) as Priya, by address; answers Android's notifications question
      const hub = JSON.parse(fs.readFileSync(path.join(OUT, 'emuhub.json'), 'utf8')) as { address: string };
      await page.getByText('Join the office hub instead').click({ timeout: 20000 });
      await page.locator('#display-name').fill('Priya Raman');
      await page.locator("input[placeholder*='priya.raman']").fill('DEX\\priya');
      await page.getByText('Enter the hub address yourself').click();
      await page.locator(".stack-v .field input.input:not(#display-name):not([placeholder*='priya'])").fill(a ?? hub.address);
      await page.locator('button[type=submit]').click();
      await page.locator('.frame').waitFor({ timeout: 30000 });
      for (let i = 0; i < 20; i++) {
        adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml'); const ui = adb('shell', 'cat', '/sdcard/ui.xml');
        const m = ui.match(/text="Allow"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
        if (m) { adb('shell', 'input', 'tap', String((+m[1] + +m[3]) >> 1), String((+m[2] + +m[4]) >> 1)); break; }
        await sleep(500);
      }
      console.log('joined');
    } else if (cmd === 'text') console.log(await page.evaluate(() => document.body.innerText));
    else if (cmd === 'eval') console.log(JSON.stringify(await page.evaluate(a), null, 1));
    else if (cmd === 'click') await page.locator(a).first().click({ timeout: 10000 });
    else if (cmd === 'fill') await page.locator(a).first().fill(b ?? '', { timeout: 10000 });
    else throw new Error(`unknown command ${cmd}`);
  } finally { await close(); }
}
