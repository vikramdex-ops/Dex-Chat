import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INSTALLER_URL, clientInvitation } from '../src/spaceguests.ts';

const base = { guestName: 'Ana Pereira', inviter: 'Priya Sharma', office: 'Dexterity Design Services', space: 'P-12 client', code: 'DEX-ABCDE-FGHJK', codeExpiresAt: new Date(2026, 11, 18).getTime(), days: 30 };

test('the invitation for a client names the Space, the office and the code, and how to join', () => {
  const t = clientInvitation(base);
  assert.match(t, /^Hello Ana,/);
  assert.match(t, /Priya Sharma has invited you to the "P-12 client" Space of Dexterity Design Services/);
  assert.ok(t.includes(INSTALLER_URL));
  assert.match(t, /paste this code: DEX-ABCDE-FGHJK/);
  assert.match(t, /until 18 December 2026\. Your access then lasts 30 days\./);
});

test('with a way in from outside the office, the browser link comes first and the code that carries it', () => {
  const t = clientInvitation({ ...base, outside: { code: 'DXC1-XYZ', link: 'https://gw.example/app/#DXC1-XYZ' } });
  assert.match(t, /1\. Open this link in a browser .*https:\/\/gw\.example\/app\/#DXC1-XYZ/);
  assert.match(t, /2\. Or install .*paste this code: DXC1-XYZ/);
  assert.ok(!t.includes('DEX-ABCDE-FGHJK'));
});
