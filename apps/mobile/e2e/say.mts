// Send a message into the emulator hub as a colleague (a new device of theirs, approved by the
// hub's owner in emuhub.mts): node apps/mobile/e2e/say.mts <convId> <text> [username]
import fs from 'node:fs';
import path from 'node:path';
import { createIdentity } from '../../../packages/core/src/index.ts';
import { HubClient } from '../../../packages/core/src/hub-client.ts';

const [convId, body, username = 'ravi'] = process.argv.slice(2);
const hub = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'out', 'emuhub.json'), 'utf8')) as { port: number; fingerprint: string };
const c = new HubClient({ identity: createIdentity(), account: { username, domain: 'DEX', displayName: username, hostname: `${username}-phone-test` } });
c.connect({ host: '127.0.0.1', port: hub.port, fp: hub.fingerprint });
await new Promise<void>((res, rej) => {
  const t = setTimeout(() => rej(new Error('not approved in 20 s')), 20000);
  c.on('state', (s: { kind: string }) => { if (s.kind === 'ready') { clearTimeout(t); res(); } });
});
await c.request('msg.send', { convId, body, clientId: `say${Date.now()}` } as never);
console.log('sent');
process.exit(0);
