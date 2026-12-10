// The app's own tooltip and scroll bars, not the system's. One tooltip for every `title` in the window
// (tooltip.ts): by mouse and by keyboard on the title bar, on neighbours at once, inside a dialog and a menu,
// at the window's edges, on a cut-off row, and what a screen reader keeps while the `title` is away.
// Scroll bars (scrollbars.css): every bar on screen is the app's 10px one in the conversation, the Switchboard,
// Preferences, a dialog taller than the window, the message box and the PDF viewer, in both themes.
// Run with POL1_ISOLATED=1 so the hub is a throwaway one on its own port.
// TIP_SHOTS=1 saves four screenshots: tooltip light and dark, scroll bar light and dark.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startOffice, launch, sleep, shot, OUT } from './harness.mts';
import { OFFICE, seedOffice } from './officeseed.mts';
import { a4Document } from '../test/pdf-fixtures.ts';

const SHOTS = process.env.TIP_SHOTS === '1';
let failed = 0;
const skipped: string[] = [];
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };
/** TIP_ONLY="PDF,keyboard": only the steps whose name has one of these words. */
const ONLY = (process.env.TIP_ONLY ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const step = async (name: string, f: () => Promise<void>) => { if (ONLY.length && !ONLY.some((o) => name.toLowerCase().includes(o))) return; try { await f(); } catch (e) { failed++; console.log(`FAIL ${name}: ${(e as Error).message.split('\n').slice(0, 12).join(' / ')}`); await dump(name).catch(() => {}); } };

const { hub, owner } = await startOffice('tooltip');
const seeded = await seedOffice(hub, owner, OFFICE, ['vikram', 'karthik']);
const { app, page } = await launch('karthik', 'Karthik Subramanian', { width: 1280, height: 800 });
let native = 0;
page.on('dialog', (d: any) => { native++; void d.dismiss().catch(() => {}); });

/** The tooltip as drawn now. */
const tip = () => page.evaluate(() => {
  const all = document.querySelectorAll<HTMLElement>('.dex-tip');
  const t = all[0];
  if (!t) return { count: 0, on: false, text: '', keys: [] as string[], more: '', side: '', left: 0, top: 0, right: 0, bottom: 0, w: 0, h: 0, bg: '', color: '', z: '', anim: '', lines: 0 };
  const r = t.getBoundingClientRect();
  const cs = getComputedStyle(t);
  return {
    count: all.length, on: t.classList.contains('on') && cs.visibility === 'visible', text: t.querySelector('.dex-tip-text')?.textContent ?? '',
    keys: [...t.querySelectorAll('kbd')].map((k) => k.textContent ?? ''), more: t.querySelector('.dex-tip-more')?.textContent ?? '', side: t.dataset.side ?? '',
    left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height, bg: cs.backgroundColor, color: cs.color, z: cs.zIndex, anim: cs.animationName,
    lines: Math.round((t.querySelector<HTMLElement>('.dex-tip-text')?.getBoundingClientRect().height ?? 0) / parseFloat(cs.lineHeight)),
  };
});
const attrs = (sel: string) => page.evaluate((s: string) => {
  const e = document.querySelector<HTMLElement>(s);
  return e ? { title: e.getAttribute('title'), label: e.getAttribute('aria-label'), desc: e.getAttribute('aria-description'), text: (e.textContent ?? '').trim() } : null;
}, sel);
const inside = (t: Awaited<ReturnType<typeof tip>>, vw = 1280, vh = 800) => t.left >= 8 - 0.5 && t.top >= 8 - 0.5 && t.right <= vw - 8 + 0.5 && t.bottom <= vh - 8 + 0.5;
const dump = async (why: string) => console.log(`dbg ${why}: ${JSON.stringify(await page.evaluate(() => ({ menu: [...document.querySelectorAll('[role^=menuitem]')].map((e) => `${(e.textContent ?? '').trim().slice(0, 24)}|${e.getAttribute('title')}`), scrims: document.querySelectorAll('.scrim').length, dialogs: [...document.querySelectorAll('.sheet,[role=dialog]')].map((e) => e.getAttribute('aria-label')), active: document.activeElement?.outerHTML.slice(0, 140), at: document.elementFromPoint(640, 420)?.outerHTML.slice(0, 140), tip: document.querySelector('.dex-tip')?.outerHTML.slice(0, 300) })))}`);
/** The pointer somewhere that has no tooltip of its own (messages carry titles, and they move). */
const away = async () => {
  const p = await page.evaluate(() => [[640, 420], [640, 300], [640, 560], [300, 22], [900, 22], [640, 780]].find(([x, y]) => { const e = document.elementFromPoint(x, y); return !!e && !e.closest('[title], [data-tip], [data-tip-overflow], #tip-fix'); }) ?? [640, 420]);
  await page.mouse.move(p[0], p[1]); await sleep(120);
};
const theme = (t: 'light' | 'dark') => page.evaluate((x: string) => { document.documentElement.dataset.theme = x; }, t);
/** Contrast of two colours (WCAG), each `rgb(r, g, b)`. */
const contrast = (a: string, b: string) => {
  const lum = (c: string) => { const [r, g, bl] = c.match(/[\d.]+/g)!.slice(0, 3).map((v) => { const x = Number(v) / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
/** Things to try the tooltip on that the app does not put on one screen together. Marked, and taken away at the end. */
const fixtures = () => page.evaluate(() => {
  document.getElementById('tip-fix')?.remove();
  const box = document.createElement('div');
  box.id = 'tip-fix';
  box.innerHTML = `
    <button id="fx-corner" title="Bottom right corner of the window, with words enough to be wide" style="position:fixed;right:0;bottom:0;width:28px;height:28px;z-index:900">c</button>
    <button id="fx-left" title="Left edge of the window, words enough to be wide" aria-label="Left" style="position:fixed;left:0;top:300px;width:24px;height:24px;z-index:900"></button>
    <div id="fx-cut" title="P-12513 Refinery revamp, area 4 pipe rack isometrics" style="position:fixed;left:420px;top:330px;width:150px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;z-index:900;background:var(--layer-solid)">P-12513 Refinery revamp, area 4 pipe rack isometrics</div>
    <div id="fx-whole" title="Area 4" style="position:fixed;left:420px;top:370px;width:150px;z-index:900;background:var(--layer-solid)">Area 4</div>
    <div id="fx-over" data-tip-overflow style="position:fixed;left:420px;top:410px;width:150px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;z-index:900;background:var(--layer-solid)">Inspection report for the hydrotest of line 6"-P-1204</div>
    <button id="fx-rich" aria-label="Search" data-tip="Search this conversation" data-tip-keys="Ctrl+Shift+F" data-tip-more="Words, files and people in it" style="position:fixed;left:620px;top:330px;z-index:900">S</button>
    <button id="fx-long" aria-label="Long" title="${'A long explanation that has to wrap onto several lines without leaving the window. '.repeat(4).trim()}" style="position:fixed;left:700px;top:330px;z-index:900">L</button>
    <button id="fx-off" disabled title="You cannot do this yet" style="position:fixed;left:780px;top:330px;z-index:900">Off</button>
    <span id="fx-outer" title="Outer words" style="position:fixed;left:860px;top:330px;z-index:900;padding:6px;background:var(--layer-solid)"><button id="fx-inner" title="Inner words" aria-label="Inner">i</button></span>
    <div id="fx-scroll" style="position:fixed;left:620px;top:410px;width:160px;height:60px;overflow:auto;z-index:900;background:var(--layer-solid)"><button id="fx-in-scroll" title="Scrolls with its list" aria-label="In a list">row</button><div style="height:300px"></div></div>
    <iframe id="fx-frame" title="A tool (frame)" style="position:fixed;left:420px;top:450px;width:120px;height:40px;z-index:900;border:1px solid"></iframe>`;
  document.body.appendChild(box);
});

try {
  const dir = (await owner.request('directory.list')).users;
  const karthikId = dir.find((x: any) => x.account.endsWith('\\karthik'))?.id as string;
  await seeded.profiles({ karthik: karthikId });
  const ids = Object.fromEntries([...seeded.ids]) as Record<string, string>;
  await owner.request('admin.setRole', { userId: karthikId, role: 'admin' });
  const sp = await owner.request('conv.create', { kind: 'space', name: 'Design', members: [karthikId, ids.priya] });
  for (let i = 1; i <= 70; i++) await owner.request('msg.send', { convId: sp.id, body: i % 9 === 0 ? '```\nconst line = "6\\"-P-1204-A1A"; // ' + 'a long line of code that runs past the edge of the message and has to scroll sideways '.repeat(2) + '\n```' : `Update ${i}: isometric ${100 + i} checked against the red-line mark-up`, clientId: `t${i}` });
  await page.reload(); await page.locator('.frame').waitFor();
  await page.getByRole('button', { name: /^Spaces/ }).first().click();
  await page.locator('.sb-row', { hasText: 'Design' }).click();
  await page.locator('.timeline').waitFor();
  await sleep(800);

  // ------------------------------------------------ 1. a title bar button, by mouse
  await step('title bar, by mouse', async () => {
    check((await tip()).count === 1, 'one tooltip element in the window');
    // by id from here on: a locator by [title] would find another button once the title is off
    const [a, b] = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.titlebar button[title]')].slice(0, 2).map((e, i) => `#${(e.id ||= `tt-${i}`)}`));
    const lens = page.locator(a);
    const second = page.locator(b);
    const before = (await attrs(a))!; const beforeB = (await attrs(b))!;
    const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight, document.body.childElementCount]);
    const rectBefore = await lens.boundingBox();
    await away();
    await lens.hover();
    const at0 = (await attrs(a))!;
    check(at0.title === null, `title bar: the title is off the button as soon as the pointer is on it ("${before.title}")`);
    check((at0.label ?? at0.desc ?? '') !== '' && (at0.label === before.title || at0.desc === before.title || before.label !== null), `title bar: its words are still there for a screen reader (aria-label "${at0.label}", description "${at0.desc}")`);
    await sleep(200);
    check(!(await tip()).on, 'title bar: nothing shows in the first 200 ms');
    await sleep(500);
    const t = await tip();
    check(t.on && t.text === before.title, `title bar: the app's tooltip shows the same words after the wait ("${t.text}")`);
    check(inside(t), `title bar: wholly inside the window (${Math.round(t.left)},${Math.round(t.top)} ${Math.round(t.w)}x${Math.round(t.h)}, ${t.side})`);
    const r = (await lens.boundingBox())!;
    check(t.top >= r.y + r.height + 6 || t.bottom <= r.y - 6, 'title bar: it does not cover the button');
    check(JSON.stringify(rectBefore) === JSON.stringify(r) && JSON.stringify(size) === JSON.stringify(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight, document.body.childElementCount])), 'title bar: nothing on the page moved or grew');
    check(Number(t.z) >= 1000, `title bar: above every layer (z-index ${t.z})`);
    if (SHOTS) await page.screenshot({ path: path.join(OUT, 'tooltip-light.png'), clip: { x: Math.max(0, r.x - 260), y: 0, width: 620, height: 150 } });
    // a neighbour: at once
    await second.hover();
    await sleep(60);
    const n = await tip();
    check(n.on && n.text === beforeB.title, `neighbour: its tooltip is up within 60 ms ("${n.text}")`);
    check((await attrs(a))!.title === before.title && (await attrs(a))!.label === before.label, 'neighbour: the first button has its title back, and no aria-label left behind');
    // Escape takes it down and the title stays off (no system tooltip in its place)
    await page.keyboard.press('Escape');
    await sleep(80);
    check(!(await tip()).on && (await attrs(b))!.title === null, 'Escape: the tooltip goes, and the title stays off while the pointer is there');
    await away();
    check((await attrs(b))!.title === beforeB.title && (await attrs(b))!.label === beforeB.label && (await attrs(b))!.desc === beforeB.desc, 'pointer away: the title is back as it was');
    // leaving before the wait is over shows nothing
    await lens.hover(); await sleep(150); await away(); await sleep(500);
    check(!(await tip()).on, 'a pointer that only passes over shows nothing');
    // scroll and window blur
    await lens.hover(); await sleep(650);
    check((await tip()).on, 'shown again');
    await page.locator('.timeline').evaluate((e: HTMLElement) => { e.scrollTop -= 200; });
    await sleep(120);
    check((await tip()).on, 'a list scrolling elsewhere in the window leaves the tooltip up');
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await sleep(60);
    check(!(await tip()).on, 'the window losing focus takes the tooltip down');
    await away();
  });

  // ------------------------------------------------ 2. by keyboard
  await step('keyboard', async () => {
    await page.keyboard.press('Tab');   // the keyboard is in use now
    const fold = page.locator('.sb-fold');
    const title = await fold.getAttribute('title');
    await fold.focus();
    const fv = await fold.evaluate((e: HTMLElement) => e.matches(':focus-visible'));
    check(fv, 'keyboard: the fold button has the keyboard focus ring');
    check(await fold.getAttribute('title') === null && await fold.getAttribute('aria-label') === title, `keyboard: title off, the same words as aria-label ("${title}")`);
    const name = await page.evaluate(() => (document.activeElement as HTMLElement).getAttribute('aria-label'));
    check(name === title, 'keyboard: the focused button still has its name');
    await sleep(650);
    const t = await tip();
    check(t.on && t.text === title && inside(t), `keyboard: the tooltip shows on focus ("${t.text}", ${t.side})`);
    await page.keyboard.press('Escape'); await sleep(60);
    check(!(await tip()).on, 'keyboard: Escape takes it down');
    await fold.evaluate((e: HTMLElement) => e.blur());
    check(await fold.getAttribute('title') === title && await fold.getAttribute('aria-label') === null, 'keyboard: focus away, the title is back and the aria-label gone');
    // a click's focus is not the keyboard's
    await page.mouse.move(640, 420); await page.mouse.down(); await page.mouse.up();
  });

  // ------------------------------------------------ 3. a click
  await step('click', async () => {
    const fold = page.locator('.sb-fold');
    const title = await fold.getAttribute('title');
    await fold.hover(); await sleep(650);
    check((await tip()).on, 'click: shown first');
    await page.mouse.down();
    check(!(await tip()).on, 'click: pressing takes the tooltip down');
    await page.mouse.up(); await sleep(300);
    const now = await fold.getAttribute('title');
    check(now !== null && now !== title, `click: the button did its work and carries its new title ("${now}")`);
    const b = (await fold.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2 + 1, b.y + b.height / 2 + 1); await sleep(700);
    check(await fold.getAttribute('title') === null && !(await tip()).on, 'click: moving on the same button takes the title off again, and shows nothing until the pointer comes back');
    await away();
    await fold.click(); await sleep(300); await away();
    check(await fold.getAttribute('title') === title, 'click: folded back, title as at the start');
  });

  // ------------------------------------------------ 4. edges, cut-off rows, rich tooltips (things put on screen for the walk)
  await step('edges and kinds', async () => {
    await fixtures();
    const over = async (id: string, wait = 650) => { await away(); await page.locator(id).hover(); await sleep(wait); return tip(); };
    let t = await over('#fx-corner');
    check(t.on && inside(t), `corner: inside the window at the bottom right (${Math.round(t.right)},${Math.round(t.bottom)}, ${t.side})`);
    t = await over('#fx-left');
    check(t.on && inside(t) && t.left >= 7.5, `left edge: pushed inside (${Math.round(t.left)}, ${t.side})`);
    check((await attrs('#fx-left'))!.label === 'Left' && (await attrs('#fx-left'))!.desc !== null, 'a button with its own name keeps it; the title becomes its description');
    t = await over('#fx-cut');
    check(t.on && t.text.startsWith('P-12513'), 'a cut-off row shows its full words');
    t = await over('#fx-whole');
    check(!t.on && (await attrs('#fx-whole'))!.title === null, 'a title that only repeats the readable label shows nothing (and the system tooltip stays away too)');
    t = await over('#fx-over');
    check(t.on && t.text.startsWith('Inspection report'), 'data-tip-overflow: the cut-off text is shown');
    t = await over('#fx-rich');
    check(t.on && t.text === 'Search this conversation' && t.keys.join('+') === 'Ctrl+Shift+F' && t.more === 'Words, files and people in it', `rich: words, key caps and a second line (${t.keys.join(' ')})`);
    t = await over('#fx-long');
    check(t.on && t.w <= 280.5 && t.lines >= 3 && inside(t), `long words wrap at 280px (${Math.round(t.w)}px wide, ${t.lines} lines)`);
    t = await over('#fx-off');
    console.log(`note a disabled button: tooltip ${t.on ? 'shows' : 'does not show'}, title ${(await attrs('#fx-off'))!.title === null ? 'off' : 'still on (the system tooltip would show)'}`);
    check(t.on && (await attrs('#fx-off'))!.title === null, 'a disabled button still explains itself');
    t = await over('#fx-inner');
    check(t.on && t.text === 'Inner words' && (await attrs('#fx-outer'))!.title === null, 'nested titles: the inner one shows, the outer is off too');
    await away();
    check((await attrs('#fx-outer'))!.title === 'Outer words' && (await attrs('#fx-inner'))!.title === 'Inner words', 'nested titles: both back');
    t = await over('#fx-in-scroll');
    check(t.on, 'in a list: shown');
    await page.locator('#fx-scroll').evaluate((e: HTMLElement) => { e.scrollTop = 4; }); await sleep(120);
    check(!(await tip()).on && (await attrs('#fx-in-scroll'))!.title === null, 'scrolling its own list takes the tooltip down (the title stays off under the pointer)');
    await away();
    await page.locator('#fx-frame').hover(); await sleep(650);
    check(!(await tip()).on && await page.locator('#fx-frame').getAttribute('title') === 'A tool (frame)', 'a frame keeps its title (its name), and gets no tooltip');
    // touch: nothing is taken, nothing shows
    await away();
    const touched = await page.evaluate(async () => {
      const e = document.getElementById('fx-rich')!; const c = document.getElementById('fx-corner')!;
      c.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'touch', clientX: 1270, clientY: 790 }));
      e.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'touch', clientX: 630, clientY: 340 }));
      await new Promise((r) => setTimeout(r, 650));
      return { title: c.getAttribute('title'), on: document.querySelector('.dex-tip')!.classList.contains('on') };
    });
    check(touched.title !== null && !touched.on, 'a finger: the title is left alone and no tooltip shows');
    // something that goes away while its tooltip is up
    await page.locator('#fx-rich').hover(); await sleep(650);
    await page.evaluate(() => document.getElementById('fx-rich')!.remove()); await sleep(80);
    check(!(await tip()).on, 'the tooltip goes with the thing it named');
    // reduced motion
    await page.emulateMedia({ reducedMotion: 'reduce' });
    t = await over('#fx-long');
    check(t.on && t.anim === 'none', `reduced motion: no animation (${t.anim})`);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await away(); await sleep(500);
    t = await over('#fx-long');
    check(t.on && t.anim !== 'none', `otherwise it eases in (${t.anim})`);
    // high contrast
    await page.emulateMedia({ forcedColors: 'active' });
    const hc = await page.evaluate(() => ({ bar: getComputedStyle(document.querySelector('.timeline')!, '::-webkit-scrollbar').width, border: getComputedStyle(document.querySelector('.dex-tip')!).borderTopColor, bg: getComputedStyle(document.querySelector('.dex-tip')!).backgroundColor }));
    check(hc.bar !== '10px', `high contrast: the scroll bar is the system's (${hc.bar})`);
    console.log(`note high contrast: tooltip background ${hc.bg}, border ${hc.border}`);
    await page.emulateMedia({ forcedColors: 'none' });
    await away();
    await page.evaluate(() => document.getElementById('tip-fix')?.remove());
  });

  // ------------------------------------------------ 5. inside a menu and a dialog
  await step('menu and dialog', async () => {
    await page.locator('.me-btn').click();
    const item = page.getByRole('menuitem', { name: /^Shortcuts/ });
    await item.waitFor({ timeout: 6000 });
    const title = await item.getAttribute('title');
    await page.mouse.move(640, 500); await sleep(100);
    await item.hover(); await sleep(650);
    let t = await tip();
    check(t.on && t.text === title && inside(t), `menu: an item's tooltip shows over the menu ("${t.text}")`);
    const same = page.getByRole('menuitem', { name: /^Control room/ });
    await same.hover(); await sleep(650);
    check(!(await tip()).on, 'menu: "Control room" titled "Control room" shows nothing');
    await page.keyboard.press('Escape'); await sleep(200);
    await page.locator('.sb-head .icon-btn.accent, .switchboard .icon-btn.accent').first().click();
    const dlg = page.locator('.scrim .dialog').last();
    await dlg.waitFor();
    // a rich tooltip on the dialog's own Close button, as a screen would ask for one
    await dlg.locator('button[aria-label="Close"]').evaluate((e: HTMLElement) => { e.dataset.tip = 'Close without saving'; e.dataset.tipKeys = 'Esc'; e.dataset.tipMore = 'Nothing is created'; });
    await page.mouse.move(640, 780); await sleep(450);
    await dlg.locator('button[aria-label="Close"]').hover(); await sleep(650);
    t = await tip();
    const scrimZ = await page.locator('.scrim').last().evaluate((e: HTMLElement) => getComputedStyle(e).zIndex);
    check(t.on && t.text === 'Close without saving' && t.keys[0] === 'Esc' && Number(t.z) > Number(scrimZ) && inside(t), `dialog: the tooltip is above the dialog (z ${t.z} over ${scrimZ}), inside the window`);
    check(await dlg.isVisible(), 'dialog: still open with the tooltip up');
    for (const th of ['light', 'dark'] as const) {
      await theme(th); await sleep(150);
      const c = await tip();
      const ratio = contrast(c.color, c.bg);
      check(ratio >= 4.5, `tooltip (${th}): words ${c.color} on ${c.bg}, contrast ${ratio.toFixed(1)}:1`);
    }
    if (SHOTS) { const b = (await dlg.boundingBox())!; await page.screenshot({ path: path.join(OUT, 'tooltip-dark.png'), clip: { x: b.x + b.width - 420, y: Math.max(0, b.y - 70), width: 460, height: 190 } }); }
    await theme('light');
    // a dialog taller than the window: its bar sits in its own margin, nothing jumps
    const g = await dlg.evaluate((e: HTMLElement) => { const cs = getComputedStyle(e); const w0 = e.clientWidth; const pad = document.createElement('div'); pad.style.height = '1600px'; e.appendChild(pad); const w1 = e.clientWidth; const bar = e.offsetWidth - e.clientWidth - 2; pad.remove(); return { gutter: cs.scrollbarGutter, padR: cs.paddingRight, padL: cs.paddingLeft, w0, w1, bar, thumb: getComputedStyle(e, '::-webkit-scrollbar').width }; });
    check(g.gutter === 'stable' && g.w0 === g.w1, `long dialog: the content keeps its width when the bar appears (${g.w0} → ${g.w1}, gutter ${g.gutter})`);
    check(g.thumb === '10px' && parseFloat(g.padR) + 10 === parseFloat(g.padL), `long dialog: a 10px bar inside the margin (left ${g.padL}, right ${g.padR} + 10px)`);
    await page.keyboard.press('Escape'); await sleep(250);
    check(!(await tip()).on && await page.locator('.scrim').count() === 0, 'dialog: Escape closes it and the tooltip with it');
  });

  // ------------------------------------------------ 6. scroll bars
  /** Every bar on screen: how wide it is. A system bar is 15-17px; the app's is 10px. */
  const bars = async (where: string, must: string[]) => {
    const r = await page.evaluate((sels: string[]) => {
      const out: Array<{ what: string; v: number; h: number; decl: string }> = [];
      for (const e of document.querySelectorAll<HTMLElement>('*')) {
        if (!e.getClientRects().length || e.closest('#tip-fix')) continue;
        const cs = getComputedStyle(e);
        const v = e.offsetWidth - e.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
        const h = e.offsetHeight - e.clientHeight - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth);
        const scrolls = /auto|scroll/.test(cs.overflowY + cs.overflowX);
        if (scrolls && (v > 0.5 || h > 0.5)) out.push({ what: `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}`, v: Math.round(v), h: Math.round(h), decl: getComputedStyle(e, '::-webkit-scrollbar').width });
      }
      const named = sels.map((s) => { const e = document.querySelector<HTMLElement>(s); if (!e) return { s, found: false, bar: '', over: false, w: 0 }; const cs = getComputedStyle(e); return { s, found: true, bar: getComputedStyle(e, '::-webkit-scrollbar').width, over: e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1, w: Math.round(e.offsetWidth - e.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth)) }; });
      return { out, named };
    }, must);
    const wrong = r.out.filter((b) => (b.v > 0.5 && b.v !== 10) || (b.h > 0.5 && b.h !== 10));
    console.log(`bars ${where}: ${r.out.length} showing (${r.out.map((b) => `${b.what} ${b.v}/${b.h}`).join(', ') || 'none'})`);
    check(wrong.length === 0, `${where}: every scroll bar showing is the app's 10px one${wrong.length ? ` (not: ${wrong.map((b) => `${b.what} ${b.v}/${b.h}`).join(', ')})` : ''}`);
    for (const n of r.named) check(n.found && n.bar === '10px', `${where}: ${n.s} ${n.found ? `is given the app's bar (${n.bar}${n.over ? `, showing ${n.w}px` : ', nothing to scroll now'})` : 'was not on screen'}`);
  };
  /** The thumb's three inks against what is behind the bar, in one theme. */
  const inks = async (sel: string, th: 'light' | 'dark') => {
    await theme(th); await sleep(120);
    const r = await page.evaluate((s: string) => {
      const e = document.querySelector<HTMLElement>(s)!;
      const probe = document.createElement('i'); document.body.appendChild(probe);
      const rgba = (v: string) => { probe.style.cssText = `position:fixed;background:${v}`; return (getComputedStyle(probe).backgroundColor.match(/[\d.]+/g) ?? []).map(Number); };
      const root = getComputedStyle(document.documentElement);
      // what is behind the bar: every painted background from the window colour up to the scroller
      let under = rgba('var(--window)').slice(0, 3);
      const chain: HTMLElement[] = []; for (let n: HTMLElement | null = e; n; n = n.parentElement) chain.unshift(n);
      for (const n of chain) { const c = (getComputedStyle(n).backgroundColor.match(/[\d.]+/g) ?? []).map(Number); const a = c[3] ?? 1; if (a > 0) under = under.map((u, i) => u + (c[i] - u) * a); }
      const over = (v: string) => { const c = rgba(v); const a = c[3] ?? 1; return `rgb(${under.map((u, i) => Math.round(u + (c[i] - u) * a)).join(', ')})`; };
      const out = { under: `rgb(${under.map(Math.round).join(', ')})`, rest: over(root.getPropertyValue('--scroll-thumb')), hover: over(root.getPropertyValue('--scroll-thumb-hover')), active: over(root.getPropertyValue('--scroll-thumb-active')), drawn: getComputedStyle(e, '::-webkit-scrollbar-thumb').backgroundColor, track: getComputedStyle(e, '::-webkit-scrollbar-track').backgroundColor, radius: getComputedStyle(e, '::-webkit-scrollbar-thumb').borderTopLeftRadius };
      probe.remove();
      return out;
    }, sel);
    const [rest, hover, active] = [contrast(r.rest, r.under), contrast(r.hover, r.under), contrast(r.active, r.under)];
    console.log(`ink ${sel} (${th}): behind ${r.under}; thumb at rest ${rest.toFixed(2)}:1, under the pointer ${hover.toFixed(2)}:1, dragged ${active.toFixed(2)}:1; drawn ${r.drawn}, track ${r.track}, radius ${r.radius}`);
    check(hover >= 3 && active >= 3 && active > hover && hover > rest, `${sel} (${th}): the thumb is at least 3:1 under the pointer (${hover.toFixed(2)}) and dragged (${active.toFixed(2)}), quieter at rest (${rest.toFixed(2)})`);
    check(/, 0\)$|transparent/.test(r.track), `${sel} (${th}): the track is clear`);
  };
  await step('scroll bars: conversation and Switchboard', async () => {
    await page.locator('.dock textarea').first().fill(Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n'));
    await sleep(300);
    await bars('conversation', ['.timeline', '.sb-list', '.dock textarea']);
    const code = await page.evaluate(() => { const p = [...document.querySelectorAll<HTMLElement>('.timeline pre, .timeline code')].find((e) => e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)); return p ? { h: Math.round(p.offsetHeight - p.clientHeight - parseFloat(getComputedStyle(p).borderTopWidth) - parseFloat(getComputedStyle(p).borderBottomWidth)), bar: getComputedStyle(p, '::-webkit-scrollbar').height } : null; });
    if (code) check(code.h === 10 && code.bar === '10px', `conversation: a code block scrolls sideways on the app's bar (${code.h}px)`); else console.log('note conversation: no code block that scrolls sideways was on screen');
    for (const th of ['light', 'dark'] as const) { await inks('.timeline', th); await inks('.sb-list', th); }
    if (SHOTS) for (const th of ['light', 'dark'] as const) {
      await theme(th); await sleep(150);
      const b = (await page.locator('.timeline').boundingBox())!;
      // the pointer on the thumb, so the stronger ink is in the picture; the Switchboard's bar is at rest beside it
      const y = await page.locator('.timeline').evaluate((e: HTMLElement) => { const r = e.getBoundingClientRect(); const len = Math.max(36, r.height * r.height / e.scrollHeight); return r.top + (e.scrollTop / (e.scrollHeight - e.clientHeight)) * (r.height - len) + len / 2; });
      await page.mouse.move(b.x + b.width - 5, y); await sleep(200);
      await page.screenshot({ path: path.join(OUT, `scrollbar-${th}.png`), clip: { x: b.x + b.width - 520, y: Math.max(0, b.y + b.height - 330), width: 520, height: Math.min(400, 800 - Math.max(0, b.y + b.height - 330)) } });
    }
    await theme('light');
    await page.locator('.dock textarea').first().fill('');
    await away();
  });
  await step('scroll bars: Preferences', async () => {
    await page.locator('.me-btn').click({ timeout: 8000 });
    await page.getByRole('menuitem', { name: /^(Settings|Preferences)/ }).first().click();
    await page.locator('.prefs').waitFor(); await sleep(500);
    await bars('Preferences', ['.prefs-index']);
    const sc = await page.evaluate(() => { const e = [...document.querySelectorAll<HTMLElement>('.sheet *, .sheet')].find((x) => x.scrollHeight > x.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(x).overflowY)); if (!e) return null; e.id ||= 'tt-prefs'; return `#${e.id}`; });
    check(!!sc, 'Preferences: the sheet scrolls');
    if (sc) for (const th of ['light', 'dark'] as const) await inks(sc, th);
    await theme('light');
    await page.keyboard.press('Escape'); await sleep(300);
  });
  await step('scroll bars: PDF viewer', async () => {
    const file = path.join(OUT, 'Tooltip walk report.pdf');
    fs.writeFileSync(file, a4Document(12));
    await page.locator('.dock input[type=file]').setInputFiles([file], { timeout: 60000 });
    await page.locator('.dock textarea').first().fill('Report for the walk');
    await page.locator('.dock textarea').first().press('Enter');
    await page.locator('.pdf-chip').first().waitFor({ timeout: 30000 });
    await page.locator('.pdf-chip').first().getByRole('button', { name: 'View', exact: true }).click();
    await page.locator('.pdfv-stage').waitFor({ timeout: 30000 });
    await page.waitForFunction(() => document.querySelectorAll('.pdfv-layer canvas').length > 0 || !!document.querySelector('.pdfv-card[role=alert]'), null, { timeout: 30000 });
    const said = await page.locator('.pdfv-card[role=alert]').innerText().catch(() => '');
    if (said) { skipped.push('PDF viewer'); console.log(`note PDF viewer NOT CHECKED: the viewer could not show the file ("${said.split(String.fromCharCode(10)).join(' ')}")`); await page.keyboard.press('Escape'); return; }
    await sleep(600);
    if (!(await page.locator('.pdfv-strip').count())) { const b = page.getByRole('button', { name: /pages|thumbnails/i }).first(); if (await b.count()) { await b.click(); await sleep(500); } }
    await bars('PDF viewer', (await page.locator('.pdfv-strip').count()) ? ['.pdfv-stage', '.pdfv-strip'] : ['.pdfv-stage']);
    if (!(await page.locator('.pdfv-strip').count())) console.log('note PDF viewer: the page list (.pdfv-strip) was not on screen');
    const tool = await page.evaluate(() => { const e = [...(document.querySelector('.pdfv-stage')!.closest('[role=dialog]') ?? document.body).querySelectorAll<HTMLElement>('button[title]')].find((x) => x.getClientRects().length && !x.disabled && (x.textContent ?? '').trim() !== x.title); if (!e) return null; e.id ||= 'tt-pdf'; return { sel: `#${e.id}`, title: e.title }; });
    if (tool) { await page.mouse.move(640, 500); await sleep(100); await page.locator(tool.sel).hover(); await sleep(650); const t = await tip(); if (!t.on) await dump(`pdf tool ${tool.sel}`); check(t.on && t.text === tool.title && inside(t), `PDF viewer: a tool's tooltip is the app's ("${t.text}")`); }
    else console.log('note PDF viewer: no titled tool found');
    await page.mouse.move(640, 500);
    await page.keyboard.press('Escape'); await sleep(300);
  });

  await step('afterwards', async () => {
    await page.evaluate(() => document.getElementById('tip-fix')?.remove());
    for (let i = 0; i < 3; i++) await page.evaluate(() => window.dispatchEvent(new Event('dex-redraw')));
    await sleep(300);
    check((await tip()).count === 1, 'still one tooltip element after the screen was drawn again three times');
    const left = await page.evaluate(() => document.querySelectorAll('[data-tip-title]').length);
    check(left === 0 && native === 0, 'nothing left marked, and no system box opened');
  });

  assert.equal(failed, 0, `${failed} check(s) failed`);
  console.log(`TOOLTIP E2E PASSED${skipped.length ? ` (not checked: ${skipped.join(', ')})` : ''}`);
} catch (e) { if (!SHOTS) await shot(page, 'tooltip-FAIL').catch(() => {}); throw e; } finally { await app.close().catch(() => {}); owner.disconnect(); await hub.stop(); }
