// An office hub for the Android emulator walks: a fresh hub on this PC (the emulator reaches it
// at 10.0.2.2), the realistic office of the desktop polish walk (people, departments, Spaces,
// Directs, files, a PDF, side-tracks, Desk items), and an owner who approves every device.
// The phone joins as Priya Raman (DEX\priya) by address; Priya's PC is a second device of hers.
//
//   node apps/mobile/e2e/emuhub.mts            (keeps running; Ctrl+C to stop)
//
// Writes apps/mobile/e2e/out/emuhub.json: { port, fingerprint, address } for the walk script.
import fs from 'node:fs';
import path from 'node:path';
import { createIdentity } from '../../../packages/core/src/index.ts';
import { HubClient } from '../../../packages/core/src/hub-client.ts';
import { Hub } from '../../../apps/hub/src/hub.ts';
import { seed } from '../../desktop/e2e/seed.mts';
import { OFFICE, seedOffice } from '../../desktop/e2e/officeseed.mts';

const PORT = Number(process.env.EMUHUB_PORT ?? 47950);
const OUT = path.join(import.meta.dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });
const dir = fs.mkdtempSync(path.join(OUT, 'hub-'));

const hub = new Hub({ dataDir: dir, name: 'Dexterity Office', port: PORT, discoveryPort: false, updates: false, holidaySeed: false });
await hub.start();

const client = async (username: string, displayName: string, hostname: string): Promise<HubClient> => {
  const c = new HubClient({ identity: createIdentity(), account: { username, domain: 'DEX', displayName, hostname } });
  c.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
  await new Promise<void>((res) => { const on = (s: { kind: string }) => { if (s.kind === 'ready') { c.off('state', on); res(); } }; c.on('state', on); });
  return c;
};

const owner = await client('vikram', 'Vikram Shah', 'VIKRAM-PC');
owner.on('event', (name: string, d: any) => {
  if (name === 'admin.pending') { console.log(`approving ${d.displayName ?? ''} on ${d.hostname ?? d.id}`); void owner.request('admin.decide', { deviceId: d.id, approve: true }).catch(() => {}); }
});
const priyaPc = await client('priya', 'Priya Raman', 'PRIYA-PC');

// the office: departments, titles, managers, seats; then the busy project Space and the rest
const asPriya = { evaluate: async (_fn: unknown, a: { hotId: string; now: number }) => {
  await priyaPc.request('remind.create', { text: 'Send bolt lengths to Vikram', messageId: a.hotId, dueAt: a.now - 60_000 } as never);
  await priyaPc.request('remind.create', { text: 'Call the client about the area 5 hold', dueAt: a.now + 2 * 3600_000 } as never);
  await priyaPc.request('remind.create', { text: 'Check the revised GA for the pipe rack in area 4', dueAt: a.now + 26 * 3600_000 } as never);
  await priyaPc.request('msg.star', { messageId: a.hotId, on: true } as never);
} };
const s = await seed(hub, owner, asPriya);
// the rest of the office (seed() made Piping and Civil and Structural with its own people)
const office = await seedOffice(hub, owner, OFFICE.filter((p) => p.dept !== 'Piping'), ['vikram', 'meera', 'anand']);
await office.profiles();
const t = new Date(); t.setHours(t.getHours() + 2, 0, 0, 0);
await owner.request('cal.create', { title: 'Design review, unit 4', startAt: t.getTime(), endAt: t.getTime() + 3600_000, attendees: [s.priyaId], online: true } as never).catch((e: Error) => console.log('cal.create:', e.message));
await owner.request('poll.create', { convId: s.sp.id, question: 'Site visit day?', options: ['Wednesday', 'Thursday'], clientId: 'poll1' } as never).catch((e: Error) => console.log('poll.create:', e.message));

fs.writeFileSync(path.join(OUT, 'emuhub.json'), JSON.stringify({ port: hub.port, fingerprint: hub.fingerprint, address: `10.0.2.2:${hub.port}`, spaceId: s.sp.id, directId: s.dm.id }, null, 2));
console.log(`EMUHUB READY 10.0.2.2:${hub.port} (data ${dir})`);

// keep the seeded colleagues talking now and then, so the phone sees live messages arrive
let n = 0;
setInterval(() => {
  const lines = ['Uploaded the revised GA.', 'Crane is on site.', 'Stress run is done for N4.', 'Can someone check the bolt list?'];
  if (process.env.EMUHUB_CHATTER === '1') void s.crew[n % s.crew.length].request('msg.send', { convId: s.sp.id, body: lines[n++ % lines.length], clientId: `c${Date.now()}` } as never).catch(() => {});
}, 45_000);
process.on('SIGINT', () => { void hub.stop?.(); process.exit(0); });
