// The chosen background on a tile with the camera off: on the person's own tile and on the other
// person's screen, for an office background and for "Your picture"; "As it is" and Blur keep the
// plain tile; with the camera on the tile adds nothing (the picture carries the background).
// The speaker's name gets a highlighter stroke (no revision cloud).
// A seat on hold is drawn in hidden line with an ON HOLD cell in the caption (no stamp).
// Two apps in a voice call. Checked in the DOM; one screenshot of the other person's screen.
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { startOffice, launch, shot, sleep, voices } from './harness.mts';

/** A small plain PNG (64 × 36, one colour), made here so the test needs no picture file. */
function png(r: number, g: number, b: number): Buffer {
  const W = 64, H = 36;
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(W * 3).map((_, i) => [r, g, b][i % 3])]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: H }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

const { owner, hub } = await startOffice('tilebg');
// Priya's microphone plays a steady tone for 3.5 s of every 8 (the stock fake microphone's short beep is often missed)
const a = await launch('priya', 'Priya Raman', { audio: voices().a });
const b = await launch('ravi', 'Ravi Kumar');
try {
  const users = (await owner.request('directory.list')).users;
  const ravi = users.find((u: any) => u.account.endsWith('ravi'))!;
  await a.page.evaluate((id) => window.dex.request('conv.create', { kind: 'direct', members: [id] }), ravi.id);
  await a.page.getByRole('button', { name: /^Direct/ }).first().click();
  await a.page.locator('.sb-row').first().click();
  await a.page.getByTitle('Open a Room with voice').click();
  const banner = b.page.locator('.room-banner');
  await banner.getByRole('button', { name: 'Join with voice' }).click({ timeout: 20000 });
  await banner.waitFor({ state: 'detached' });

  const priyaDevice = await a.page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.room-tile[data-device]')].find((t) => /· You/.test(t.getAttribute('aria-label') ?? ''))!.dataset.device!);
  /** Priya's tile as each of the two apps draws it. */
  const tile = (page: any) => page.locator(`.room-tile[data-device="${priyaDevice}"]`).first();
  const seen = (page: any) => tile(page).evaluate((t: HTMLElement) => {
    const face = t.querySelector<HTMLElement>('.room-face')!;
    const cap = t.querySelector<HTMLElement>('.room-cap')!;
    return {
      backdrop: t.dataset.backdrop ?? null, video: t.classList.contains('has-video'), image: getComputedStyle(face).backgroundImage.slice(0, 28), size: getComputedStyle(face).backgroundSize.split(',')[0],
      avatar: !!face.querySelector('.avatar'), cap: cap.innerText.trim(), capSolid: !/rgba\(.*, 0\)|transparent/.test(getComputedStyle(cap).backgroundColor),
    };
  });
  const until = async (page: any, want: string | null, what: string) => {
    for (let i = 0; i < 100; i++) { if ((await seen(page)).backdrop === want) return; await sleep(100); }
    assert.fail(`${what}: the tile shows ${JSON.stringify(await seen(page))}`);
  };
  const pick = async (name: string | RegExp) => {
    await a.page.locator('.room-tools button[title^="What is behind you"], button[title^="What is behind you"]').first().click();
    await a.page.locator('.room-bg-grid').getByRole('radio', { name }).click();
    await a.page.keyboard.press('Escape');
  };
  await tile(b.page).waitFor({ timeout: 20000 });

  // nothing chosen: the plain grid tile, on both screens
  for (const p of [a.page, b.page]) { const s = await seen(p); assert.equal(s.backdrop, null); assert.match(s.image, /^linear-gradient/, 'the plain grid'); }

  // Blueprint, camera off: behind the initial on her own tile and on Ravi's screen
  await pick('Blueprint');
  await until(a.page, 'blueprint', 'her own tile');
  await until(b.page, 'blueprint', "on Ravi's screen");
  for (const p of [a.page, b.page]) {
    const s = await seen(p);
    assert.match(s.image, /^url\("data:image\/jpeg;base64/, 'the background is drawn');
    assert.equal(s.size, 'cover');
    assert.equal(s.avatar, true, 'the initial stays');
    assert.equal(s.capSolid, true, 'the caption keeps its own solid plate, so the name reads on any background');
    assert.equal(s.video, false);
  }
  assert.match((await seen(b.page)).cap, /PRIYA/);
  assert.match((await seen(a.page)).cap, /YOU/);
  await shot(b.page, 'tilebg-01-blueprint-seen-by-ravi');

  // the other office backgrounds too
  await pick('Drafting sheet');
  await until(b.page, 'drafting', "on Ravi's screen");
  await pick('Plain studio');
  await until(b.page, 'studio', "on Ravi's screen");
  await until(a.page, 'studio', 'her own tile');

  // Blur and As it is have nothing to show without a camera: the plain tile again
  await pick('Blur');
  await until(a.page, null, 'her own tile, blur');
  await until(b.page, null, "on Ravi's screen, blur");
  assert.match((await seen(b.page)).image, /^linear-gradient/);

  // Your picture: kept on her PC, and her app hands a small copy to Ravi's
  await a.page.locator('button[title^="What is behind you"]').first().click();
  await a.page.locator('.room-bg-menu input[type="file"]').setInputFiles({ name: 'site.png', mimeType: 'image/png', buffer: png(40, 110, 90) });
  await a.page.keyboard.press('Escape');
  await until(a.page, 'custom', 'her own tile, her picture');
  await until(b.page, 'custom', "on Ravi's screen, her picture");
  assert.match((await seen(b.page)).image, /^url\("data:image\/jpeg;base64/);

  // camera on: the picture carries the background; camera off again: the tile shows it again
  await pick('Blueprint');
  await until(b.page, 'blueprint', "on Ravi's screen");
  await a.page.getByRole('button', { name: /^Camera (on|off)$/ }).first().click();
  await tile(b.page).and(b.page.locator('.has-video')).waitFor({ timeout: 30000 });
  await until(b.page, null, "on Ravi's screen, camera on");
  await until(a.page, null, 'her own tile, camera on');
  await a.page.getByRole('button', { name: /^Camera (on|off)$/ }).first().click();
  await until(a.page, 'blueprint', 'her own tile, camera off again');
  await until(b.page, 'blueprint', "on Ravi's screen, camera off again");

  // the speaker: a highlighter stroke over the name (no revision cloud round the tile), on a plain tile and on a background.
  const stroke = () => b.page.evaluate(async (dev) => {
    for (let i = 0; i < 1200; i++) {
      const t = document.querySelector<HTMLElement>(`.room-tile[data-device="${dev}"]`);
      const name = t?.querySelector<HTMLElement>('.room-cap > span');
      if (t && name && t.classList.contains('speaking')) {
        const band = getComputedStyle(name, '::before');
        if (band.opacity === '1')
          return { ink: band.backgroundColor, name: getComputedStyle(name).color, cloud: getComputedStyle(t, '::after').content, label: t.getAttribute('aria-label') };
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    const t = document.querySelector<HTMLElement>(`.room-tile[data-device="${dev}"]`);
    console.error('STROKE MISS', t?.className, t?.getAttribute('aria-label'), [...document.querySelectorAll('.room-tile')].map((x) => x.className).join(' | '));
    return null;
  }, priyaDevice);
  const quietBand = () => b.page.evaluate(async (dev) => {
    for (let i = 0; i < 300; i++) {
      const t = document.querySelector<HTMLElement>(`.room-tile[data-device="${dev}"]`);
      const name = t?.querySelector<HTMLElement>('.room-cap > span');
      if (t && name && !t.classList.contains('speaking') && getComputedStyle(name, '::before').opacity === '0') return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  }, priyaDevice);
  for (const where of ['on a background', 'on the plain tile']) {
    const s = await stroke();
    assert.ok(s, `Priya is heard speaking on Ravi's screen (${where})`);
    assert.equal(s!.ink, 'rgb(255, 228, 92)', 'the highlighter ink is over her name');
    assert.equal(s!.name, 'rgb(21, 25, 27)', 'her name is in ink on the stroke');
    assert.equal(s!.cloud, 'none', 'no revision cloud round the tile');
    assert.match(s!.label ?? '', /speaking/);
    // she turns her mic off: the stroke goes; on again for the next round
    await a.page.locator('button[title="Turn your mic off"]').click();
    assert.equal(await quietBand(), true, 'the stroke goes when she stops');
    await a.page.locator('button[title="Turn your mic on"]').click();
    if (where === 'on a background') { await pick('As it is'); await until(b.page, null, "on Ravi's screen, as it is"); }
  }
  // on hold: her seat on Ravi's screen is drawn in hidden line (dashed, the initial as an outline) and the caption
  // gains an ON HOLD cell; no stamp across her, and no background while she is away. Her own card is dashed too.
  await pick('Blueprint');
  await until(b.page, 'blueprint', "on Ravi's screen");
  await a.page.locator('.tb-controls button.held-btn').click();
  await a.page.locator('.held-bar').waitFor({ timeout: 10000 });
  await b.page.locator(`.room-tile.on-hold[data-device="${priyaDevice}"]`).waitFor({ timeout: 10000 });
  const held = await tile(b.page).evaluate((t: HTMLElement) => {
    const face = getComputedStyle(t.querySelector('.room-face')!);
    const av = getComputedStyle(t.querySelector('.room-face .avatar')!);
    return {
      cell: t.querySelector('.room-cap .room-hold-cell')?.textContent ?? null, stamp: !!t.querySelector('.room-hold-stamp'), backdrop: t.dataset.backdrop ?? null,
      border: face.borderTopStyle, image: face.backgroundImage, avatarOutline: av.outlineStyle, cap: getComputedStyle(t.querySelector('.room-cap')!).borderTopStyle, label: t.getAttribute('aria-label'),
    };
  });
  assert.equal(held.cell, 'ON HOLD');
  assert.equal(held.stamp, false, 'no stamp across the person');
  assert.equal(held.backdrop, null);
  assert.equal(held.border, 'dashed');
  assert.equal(held.image, 'none');
  assert.equal(held.avatarOutline, 'dashed');
  assert.equal(held.cap, 'dashed');
  assert.match(held.label ?? '', /on hold/);
  assert.equal(await a.page.locator('.held-bar').evaluate((e: HTMLElement) => getComputedStyle(e).borderTopStyle), 'dashed');
  await shot(b.page, 'tilebg-02-on-hold-seen-by-ravi');
  await a.page.locator('.held-bar').getByRole('button', { name: 'Resume' }).click();
  await b.page.locator('.room-tile.on-hold').waitFor({ state: 'detached', timeout: 15000 });
  await until(b.page, 'blueprint', "on Ravi's screen, back from hold");
  assert.equal(await tile(b.page).locator('.room-hold-cell').count(), 0);
  console.log('TILEBG E2E PASSED');
} catch (e) { await shot(a.page, 'tilebg-FAIL-priya').catch(() => {}); await shot(b.page, 'tilebg-FAIL-ravi').catch(() => {}); throw e; } finally { await a.app.close().catch(() => {}); await b.app.close().catch(() => {}); owner.disconnect(); await hub.stop(); }
