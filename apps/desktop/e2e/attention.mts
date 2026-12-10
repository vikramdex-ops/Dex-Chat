// Not missing a message (attention.tsx, chat/message-summary.ts): what the window asks of the
// taskbar, tray and notifications while it is not in front, the counts in the Switchboard,
// "While you were away" on coming back, and the two Preferences. The taskbar, tray and toasts
// themselves are drawn by Windows and are not looked at here: only what is sent to them.
import assert from 'node:assert/strict';
import https from 'node:https';
import { startOffice, launch, shot, sleep } from './harness.mts';
const { owner, hub } = await startOffice('attention');
const { app, page } = await launch('priya', 'Priya Raman');
try {
  const users = (await owner.request('directory.list')).users;
  const priya = users.find((u: any) => u.account.endsWith('priya'))!;
  const sp = await owner.request('conv.create', { kind: 'space', name: 'P-12 Piping', members: [priya.id] }) as any;
  const dm = await owner.request('conv.create', { kind: 'direct', members: [priya.id] }) as any;
  const sheet = Buffer.alloc(56_000, 1);
  const file = await new Promise<any>((resolve, reject) => {
    const q = https.request({ host: '127.0.0.1', port: hub.port, path: `/files?name=${encodeURIComponent('Local Element Forces.xlsx')}&type=${encodeURIComponent('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')}`, method: 'POST', rejectUnauthorized: false, headers: { authorization: `Bearer ${owner.session!.fileToken}`, 'content-length': String(sheet.length) } },
      (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve(JSON.parse(t))); });
    q.on('error', reject); q.end(sheet);
  });
  // what the window sends to the main process (the real handlers stay, so they run too)
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as any; g.seen = { notes: [], badges: [], clears: [], flashes: 0 };
    ipcMain.on('app:notify', (_e, t, b, _l, m) => g.seen.notes.push([t, b, m?.convId ?? null]));
    ipcMain.on('app:badge', (_e, n, look) => g.seen.badges.push([n, look?.label ?? null, look?.tooltip ?? null, typeof look?.overlay === 'string' && look.overlay.startsWith('data:image/png')]));
    ipcMain.on('app:notifyClear', (_e, id) => g.seen.clears.push(id));
    ipcMain.on('app:flash', () => { g.seen.flashes++; });
  });
  const seen = () => app.evaluate(() => (globalThis as any).seen);
  // the Switchboard: Direct opens Nib's welcome (so it is read, and the counts below are only what arrives) and folds to tiles
  await page.getByRole('button', { name: /^Direct/ }).first().click();
  await page.locator('.sb-fold').waitFor();
  if (await page.locator('.sb-fold[aria-expanded=false]').count()) await page.locator('.sb-fold').click();
  await page.locator('.sb-lenses').waitFor();
  await page.locator('.sb-lenses button', { hasText: /^All/ }).click();
  // the conversation on screen is read on coming back: keep one open that nothing below is sent to
  await page.locator('.sb-row', { hasText: 'Office' }).click();
  await sleep(1500);

  // away from the app: a Direct message, a file with no text, an ordinary Space message, a mention
  // (under the test driver the page always reports focus, so being away is told to the page itself)
  await page.evaluate(() => { (document as any).hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
  const leftAt = Date.now();
  await owner.request('msg.send', { convId: dm.id, body: 'Can you check line 101?', clientId: 'a1' }); await sleep(500);
  await owner.request('msg.send', { convId: dm.id, body: '', clientId: 'a2', files: [file.id] }); await sleep(500);
  await owner.request('msg.send', { convId: sp.id, body: 'ordinary update', clientId: 'a3' }); await sleep(500);
  const mention = await owner.request('msg.send', { convId: sp.id, body: `<@${priya.id}> please look`, clientId: 'a4' }) as any; await sleep(1500);
  let s = await seen();
  console.log('notes', JSON.stringify(s.notes)); console.log('badges', JSON.stringify(s.badges)); console.log('flashes', s.flashes);
  assert.deepEqual(s.notes.map((n: any) => n[0]), ['Vikram Shah', 'Vikram Shah · 2 new', 'Vikram Shah in P-12 Piping', 'Vikram Shah mentioned you in P-12 Piping · 2 new']);
  assert.equal(s.notes[0][1], 'Can you check line 101?');
  assert.equal(s.notes[1][1], 'Shared a file: Local Element Forces.xlsx · Excel workbook · 56 KB', 'a file has words: no blank notification');
  assert.equal(s.notes[1][2], dm.id); assert.equal(s.notes[3][2], sp.id);
  const last = s.badges.at(-1);
  // what already needed her (Nib's welcome): the counts are what arrived on top of it
  const base: number = s.badges[0][0] - 1;
  assert.equal(last[0], base + 3); assert.equal(last[1], String(base + 3)); assert.equal(last[3], true, 'the count is drawn for the taskbar');
  assert.ok(last[2].startsWith(`Dexterity Connect - ${base + 3} unread (`) && last[2].includes('2 from Vikram Shah') && last[2].includes('1 in P-12 Piping'), last[2]);
  assert.deepEqual(s.clears, [], 'no notification is taken back while its conversation is unread');
  assert.equal(s.flashes, 3, 'flashes for the Direct message, the file and the mention; not for an ordinary Space message');

  // the Switchboard counts
  await page.locator('.sb-lenses button', { hasText: /^All/ }).click();
  await page.locator('.sb-row').first().waitFor();
  const rows = await page.locator('.sb-row').evaluateAll((els) => els.map((e) => [e.querySelector('.sb-name, .sb-title')?.textContent ?? e.textContent?.slice(0, 30), e.querySelector('.badge, .sb-count')?.textContent ?? '']));
  const chips = await page.locator('.sb-lenses button').evaluateAll((els) => els.map((e) => [e.textContent, e.getAttribute('aria-label')]));
  console.log('rows', JSON.stringify(rows)); console.log('chips', JSON.stringify(chips));
  assert.ok(rows.some((r) => r[1] === '2'), 'the Direct conversation shows 2 unread');
  assert.ok(chips.some((c) => new RegExp((base + 3) + ' unread for you').test(c[1] ?? '')), 'a lens chip counts what needs you');

  // coming back after a minute: While you were away
  await sleep(Math.max(0, 61_000 - (Date.now() - leftAt)));
  await page.evaluate(() => { delete (document as any).hasFocus; window.dispatchEvent(new Event('focus')); });
  const list = page.locator('.away-list');
  await list.waitFor({ timeout: 5000 });
  console.log('away', JSON.stringify(await list.innerText()));
  s = await seen(); console.log('on return: clears', JSON.stringify(s.clears), 'badge', JSON.stringify(s.badges.at(-1)));
  // (Nib may have written meanwhile: its row is extra)
  assert.match(await list.innerText(), /While you were away\s*· [23]/i);
  assert.equal(await list.locator('.away-row', { hasText: 'shared Local Element Forces.xlsx' }).count(), 1, 'the Direct conversation, by its newest message');
  assert.match(await list.locator('.away-row', { hasText: 'P-12 Piping' }).innerText(), /please look[\s\S]*2 new/);
  await shot(page, 'attention-01-away');
  // a row opens its conversation; read, its notification is taken back and it leaves the list
  await list.locator('.away-row', { hasText: 'Local Element Forces.xlsx' }).click();
  await page.locator('.msg', { hasText: 'Can you check line 101?' }).waitFor();
  await sleep(1500);
  s = await seen(); console.log('clears', JSON.stringify(s.clears), 'badge', JSON.stringify(s.badges.at(-1)));
  if (await list.count()) {
    console.log('away after opening', JSON.stringify(await list.innerText()));
    await list.getByRole('button', { name: 'Mark all read' }).click();
  }
  await list.waitFor({ state: 'detached', timeout: 5000 });
  await sleep(1500);
  s = await seen(); console.log('clears', JSON.stringify(s.clears), 'badge', JSON.stringify(s.badges.at(-1)));
  assert.ok(s.badges.at(-1)[0] <= base, 'nothing more needs you once all is read');
  assert.ok(s.clears.includes(dm.id), 'opened from the list, the Direct conversation is read');
  assert.ok(s.clears.includes(sp.id), 'a read conversation takes its notification back');

  // a side-track reply counts as unread like any message: the count rises, its notification stays on
  // coming back while still unread, it is in "While you were away", and it goes once the conversation is read
  const spCount = () => page.locator('.sb-row', { hasText: 'P-12 Piping' }).locator('.badge, .sb-count').textContent({ timeout: 1000 }).catch(() => '');
  assert.equal(await spCount(), '', 'P-12 Piping read before the reply');
  await page.evaluate(() => { (document as any).hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
  const leftAgain = Date.now();
  const before = s.clears.length;
  const notesBefore = s.notes.length;
  const parentId = mention.id ?? mention.message?.id;
  await owner.request('msg.send', { convId: sp.id, parentId, body: 'one more point on that', clientId: 'a5' }); await sleep(1500);
  s = await seen(); console.log('side-track', JSON.stringify(s.notes.at(-1)), 'clears', s.clears.length - before);
  assert.equal(s.notes.length, notesBefore + 1);
  assert.equal(s.notes.at(-1)[0], 'Vikram Shah replied in a side-track in P-12 Piping');
  assert.equal(s.notes.at(-1)[1], 'one more point on that');
  assert.equal(await spCount(), '1', 'the Switchboard counts the reply as unread');
  await owner.request('msg.send', { convId: sp.id, parentId, body: 'and the support at node 40', clientId: 'a6' }); await sleep(1500);
  s = await seen();
  assert.equal(s.notes.at(-1)[0], 'Vikram Shah replied in a side-track in P-12 Piping · 2 new', 'the title counts replies like any message');
  assert.equal(await spCount(), '2');
  assert.equal(s.clears.length, before, 'not taken back while away');
  await sleep(Math.max(0, 61_000 - (Date.now() - leftAgain)));
  await page.evaluate(() => { delete (document as any).hasFocus; window.dispatchEvent(new Event('focus')); });
  await list.waitFor({ timeout: 5000 });
  const awayText = await list.innerText();
  console.log('away (side-track)', JSON.stringify(awayText));
  assert.match(await list.locator('.away-row', { hasText: 'P-12 Piping' }).innerText(), /node 40[\s\S]*2 new/, 'the reply is in While you were away, "2 new" as the hub counts');
  await sleep(800);
  s = await seen();
  assert.deepEqual(s.clears.slice(before), [], 'back in the app on another conversation: still unread, so its notification stays');
  await shot(page, 'attention-02-side-track-away');
  // read: open the conversation (at its newest message); the replies are read with it
  await list.locator('.away-row', { hasText: 'P-12 Piping' }).click();
  await page.locator('.msg', { hasText: 'please look' }).first().waitFor();
  await sleep(2000);
  s = await seen(); console.log('after reading: clears', JSON.stringify(s.clears.slice(before)));
  assert.deepEqual(s.clears.slice(before), [sp.id], 'taken back once read');
  assert.equal(await spCount(), '');
  const fromHub = (await owner.request('conv.list')).find((c: any) => c.id === sp.id) as any;
  assert.ok(fromHub.reads[priya.id] >= fromHub.lastReplyId, 'the hub has her read up to the newest reply');

  // a reply while the app is in front on another conversation (2a): toast, still there after leaving and coming back, gone when read
  await page.locator('.sb-row', { hasText: 'Office' }).click();
  await sleep(1000);
  const before2 = s.clears.length;
  await owner.request('msg.send', { convId: sp.id, parentId, body: 'last one, promise', clientId: 'a7' }); await sleep(1500);
  s = await seen();
  assert.equal(s.notes.at(-1)[0], 'Vikram Shah replied in a side-track in P-12 Piping');
  assert.equal(await spCount(), '1');
  await page.evaluate(() => { (document as any).hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
  await sleep(500);
  await page.evaluate(() => { delete (document as any).hasFocus; window.dispatchEvent(new Event('focus')); });
  await sleep(800);
  s = await seen();
  assert.deepEqual(s.clears.slice(before2), [], 'leave and return: still unread, still there');
  await page.locator('.sb-row', { hasText: 'P-12 Piping' }).click();
  await sleep(2000);
  s = await seen();
  assert.deepEqual(s.clears.slice(before2), [sp.id], 'read: taken back');
  assert.equal(await spCount(), '');

  // an open side-track reads its replies as they arrive, even with the conversation scrolled up (window in front)
  for (let i = 0; i < 40; i++) await owner.request('msg.send', { convId: sp.id, body: `filler ${i} to make the conversation scroll`, clientId: `f${i}` });
  await sleep(1500);
  await page.locator('.msg', { hasText: 'please look' }).first().scrollIntoViewIfNeeded();
  await page.locator('.msg', { hasText: 'please look' }).first().locator('.branch-tag').click();
  await page.locator('.track-replies').waitFor();
  await page.locator('.timeline').first().evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  await sleep(1000);
  const inTrack = await owner.request('msg.send', { convId: sp.id, parentId, body: 'seen in the open side-track', clientId: 'a9' }) as any;
  await page.locator('.track-replies', { hasText: 'seen in the open side-track' }).waitFor();
  await sleep(2000);
  assert.equal(await spCount(), '', 'read as it arrived in the open side-track');
  const readNow = (await owner.request('conv.list')).find((c: any) => c.id === sp.id) as any;
  assert.equal(readNow.reads[priya.id], inTrack.id ?? inTrack.message?.id, 'the hub has her read up to that reply');

  // a deleted group (hidden, not erased) asks for nothing: its count, its row and its notification go with it
  const gone = await owner.request('conv.create', { kind: 'space', name: 'Rack survey', members: [priya.id] }) as any;
  await page.evaluate(() => { (document as any).hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
  await sleep(800);
  const quiet: number = (await seen()).badges.at(-1)[0];
  await owner.request('msg.send', { convId: gone.id, body: `<@${priya.id}> survey is in`, clientId: 'a10' }); await sleep(1500);
  s = await seen();
  assert.equal(s.notes.at(-1)[2], gone.id); assert.equal(s.badges.at(-1)[0], quiet + 1);
  await owner.request('conv.delete', { convId: gone.id }); await sleep(1500);
  s = await seen(); console.log('deleted group: badge', JSON.stringify(s.badges.at(-1)), 'clears', JSON.stringify(s.clears.slice(-2)));
  assert.equal(s.badges.at(-1)[0], quiet, 'a deleted group is not counted');
  assert.ok(s.clears.includes(gone.id), 'its notification is taken back');
  assert.equal(await page.locator('.sb-row', { hasText: 'Rack survey' }).count(), 0, 'and it is not in the Switchboard');
  await page.evaluate(() => { delete (document as any).hasFocus; window.dispatchEvent(new Event('focus')); });
  await sleep(500);

  // Preferences
  await page.keyboard.press('Control+,');
  await page.getByRole('heading', { name: 'Notifications' }).waitFor();
  await page.getByRole('group', { name: 'Remind me of unread messages' }).getByRole('button', { name: '15 min' }).click();
  await page.getByLabel('While you were away').click();
  await sleep(500);
  const set = await page.evaluate(() => window.dex.getState().then((x) => x.settings));
  assert.equal(set.remindAfter, 15); assert.equal(set.awayList, false);
  const history = await app.evaluate(async ({ Notification }) => { try { return (await (Notification as any).getHistory?.())?.map((n: any) => [n.id, n.groupId, n.title]) ?? 'no getHistory'; } catch (e) { return String(e); } });
  console.log('Action Center', JSON.stringify(history));

  // signed out (this PC leaves the hub) with something unread: the count, the tray's words and the notification go at once (2b, 2d)
  await page.keyboard.press('Escape');
  await page.evaluate(() => { (document as any).hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
  await owner.request('msg.send', { convId: dm.id, body: 'one before you go', clientId: 'a8' }); await sleep(1500);
  s = await seen();
  assert.ok(s.badges.at(-1)[0] >= 1, 'unread before signing out');
  const before3 = s.clears.length;
  await page.evaluate(() => window.dex.forgetHub());
  await sleep(2000);
  s = await seen(); console.log('signed out: badge', JSON.stringify(s.badges.at(-1)), 'clears', JSON.stringify(s.clears.slice(before3)));
  assert.deepEqual(s.badges.at(-1).slice(0, 3), [0, '', 'Dexterity Connect'], 'no count, no names left on the taskbar or tray');
  assert.ok(s.clears.slice(before3).includes(dm.id), 'the signed-out account\'s notification is taken back');
  console.log('ATTENTION E2E PASSED');
} catch (e) { await shot(page, 'attention-FAIL'); throw e; } finally { await app.close(); owner.disconnect(); await hub.stop(); }
