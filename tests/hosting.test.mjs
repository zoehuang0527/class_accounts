import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { platformPath, portalPath } from '../public/platforms.js';

test('the locked build keeps eight routes and the original role deployment entry', () => {
  execFileSync(process.execPath, ['scripts/build-hosting.mjs'], {stdio: 'inherit'});
  const platforms = Object.keys(JSON.parse(readFileSync('scripts/platforms.json', 'utf8')));
  assert.equal(platforms.length, 7);
  assert.equal(platformPath('role', false), '/roles/');
  assert.equal(platformPath('messageboard', false), '/platforms/messageboard/');
  for (const platform of platforms) {
    const url = platformPath(platform, true);
    assert.equal(url, '/platforms/' + platform + '/');
    assert.equal(portalPath(platform), '/?platform=' + platform);
    const index = readFileSync('.firebase/class-accounts-hosting' + url + 'index.html', 'utf8');
    assert.ok(index.includes('data-platform="' + platform + '"'));
    assert.ok(index.includes('src="/platform-entry.js"'));
  }
  const score = readFileSync('.firebase/class-accounts-hosting/platforms/score/firebase.js', 'utf8');
  assert.ok(score.includes('stableGradeChanges'));
  assert.ok(readFileSync('.firebase/class-accounts-hosting/roles/firebase.js', 'utf8').includes('assignees'));
  const output = '.firebase/class-accounts-hosting';
  for (const file of readdirSync(output, {recursive:true}).filter(file => /\.m?js$/.test(file))) {
    execFileSync(process.execPath, ['--check', join(output, file)]);
  }
});
