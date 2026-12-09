import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { portalPath } from '../public/platforms.js';

const origin = 'https://class-accounts-zoe-20261206.web.app';
const platforms = JSON.parse(readFileSync(new URL('./platforms.json', import.meta.url), 'utf8'));
const timeout = () => AbortSignal.timeout(15000);

for (const [name, {site}] of Object.entries(platforms)) {
  const direct = await fetch(origin + '/platforms/' + name + '/', {signal: timeout()});
  assert.equal(direct.status, 200, name + ' entry');
  assert.ok((await direct.text()).includes('data-platform="' + name + '"'), name + ' central gate');
  const old = await fetch('https://' + site + '.web.app/', {redirect:'manual', signal:timeout()});
  assert.equal(old.status, 302, site + ' redirect');
  assert.equal(old.headers.get('location'), origin + portalPath(name), site + ' destination');
}
const role = await fetch('https://class-role-board-6e92.web.app/', {signal:timeout()});
assert.equal(role.url, origin + '/roles/');
assert.equal(role.status, 200);
console.log('Eight platform destinations and central entries verified.');
