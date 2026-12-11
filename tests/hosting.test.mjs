import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { platformPath, portalPath } from '../public/platforms.js';
import { publicationStatus } from '../public/batch-publish.js';

test('publication status distinguishes new, revised, unchanged and missing drafts', () => {
  assert.deepEqual(publicationStatus('12/11 · 出席', ''), {label: '待發布', pending: true});
  assert.deepEqual(publicationStatus('12/11 · 遲到', '12/11 · 出席'), {label: '已修改，待發布', pending: true});
  assert.deepEqual(publicationStatus('12/11 · 遲到 ', '12/11 · 遲到'), {label: '已發布', pending: false});
  assert.deepEqual(publicationStatus('', '12/11 · 出席'), {label: '已發布', pending: false});
  assert.deepEqual(publicationStatus('', ''), {label: '尚未有紀錄', pending: false});
});

test('the locked build keeps eight routes and the original role deployment entry', async () => {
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
  const attendanceRoot = '.firebase/class-accounts-hosting/platforms/attendance/';
  const attendanceStorage = readFileSync(attendanceRoot + 'storage.js', 'utf8');
  assert.match(attendanceStorage, /export async function openStorage/);
  assert.ok(attendanceStorage.includes("collection(db, 'students')"));
  assert.ok(!attendanceStorage.includes('signInWithEmailAndPassword'));
  assert.ok(readFileSync(attendanceRoot + 'firebase-config.js', 'utf8').includes('/__/firebase/init.json'));
  const score = readFileSync('.firebase/class-accounts-hosting/platforms/score/firebase.js', 'utf8');
  assert.ok(score.includes('stableGradeChanges'));
  const active = new Set(['2', '5', '8']);
  for (const platform of ['score', 'homework']) {
    const root = '.firebase/class-accounts-hosting/platforms/' + platform;
    const data = await import(pathToFileURL(resolve(root, 'data.js')));
    const missing = platform === 'score' ? data.submittedChanges : data.missingSubmissions;
    assert.deepEqual(missing({'2':'late', '5':'missing'}, active), {'5':'submitted', '8':'submitted'});
    assert.deepEqual(missing({}, new Set()), {});
    const app = readFileSync(root + '/app.js', 'utf8');
    assert.ok(app.includes('state.activeSeats.size'));
    assert.ok(app.includes('historyStudent.replaceChildren'));
    assert.ok(readFileSync(root + '/firebase.js', 'utf8')
      .includes('currentRoster).statuses, Object.keys(currentRoster)'));
  }
  assert.ok(readFileSync('.firebase/class-accounts-hosting/roles/firebase.js', 'utf8').includes('assignees'));
  const output = '.firebase/class-accounts-hosting';
  for (const file of readdirSync(output, {recursive:true}).filter(file => /\.m?js$/.test(file))) {
    execFileSync(process.execPath, ['--check', join(output, file)]);
  }
});
