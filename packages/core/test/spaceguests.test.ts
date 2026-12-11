import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INSTALLER_URL, clientInvitation } from '../src/spaceguests.ts';

const link = 'https://gw.example/app/#DXC1-XYZ';
const base = { guestName: 'Ana Pereira', inviter: 'Priya Sharma', office: 'Dexterity Design Services', space: 'P-12 client', link, codeExpiresAt: new Date(2026, 11, 18).getTime(), days: 30 };

test('the invitation for a client names the Space and the office, and the browser link is the way in', () => {
  const t = clientInvitation(base);
  assert.match(t, /^Hello Ana,/);
  assert.match(t, /Priya Sharma has invited you to the "P-12 client" Space of Dexterity Design Services/);
  assert.match(t, /Open this link in your browser to join\. There is nothing to install: https:\/\/gw\.example\/app\/#DXC1-XYZ/);
  assert.match(t, /The link can be used once, until 18 December 2026\. Your access then lasts 30 days/);
  assert.match(t, /You will see this Space and the people in it/);
});

test('guests join in the browser only: nothing to install, no code to paste in an app', () => {
  for (const t of [clientInvitation(base), clientInvitation({ ...base, space: null, people: ['Priya Sharma', 'Ravi Kumar'] })]) {
    assert.ok(!t.includes(INSTALLER_URL), 'no installer');
    assert.doesNotMatch(t, /install Dexterity Connect|Join as a guest or client|paste this code|for Windows/i);
    assert.doesNotMatch(t, /DEX-[A-Z2-9]{5}/);
  }
  assert.match(clientInvitation({ ...base, space: null, people: ['Priya Sharma', 'Ravi Kumar'] }), /meet with Priya Sharma, Ravi Kumar\.[\s\S]*only the people named above/);
});
