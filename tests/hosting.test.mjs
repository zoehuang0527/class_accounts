import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { canUseFeature, features, platformPath, portalPath } from '../public/platforms.js';
import { publicationStatus } from '../public/batch-publish.js';
import { dateInTaipei, homepageEntries } from '../public/homepage.js';

test('portal and sidebar use the same role, approval and student-binding checks', () => {
  const policy = {guest: {contact: true, homework: true, messageboard: true},
    parent: {contact: true, homework: true, semester: true}, student: {score: true}};
  const visible = account => features.map(([id]) => id).filter(id => canUseFeature(id, {...account, policy}));
  assert.deepEqual(visible({}), ['contact']);
  assert.deepEqual(visible({admin: true, user: {}}), features.map(([id]) => id));
  assert.deepEqual(visible({user: {}, application: {role: 'parent', status: 'pending'}}), []);
  assert.deepEqual(visible({user: {}, application: {role: 'parent', status: 'approved'}}), ['contact']);
  assert.deepEqual(visible({user: {}, application: {role: 'parent', status: 'approved', studentId: 'seat-1'}}),
    ['contact', 'homework', 'semester']);
  assert.deepEqual(visible({user: {}, application: {role: 'student', status: 'approved', studentId: 'seat-1'}}), ['score']);
});

test('homepage uses Taipei dates and only shows upcoming items the account may view', () => {
  const today = dateInTaipei(Date.parse('2026-12-14T16:00:00Z'));
  assert.equal(today, '2026-12-15');
  const entries = [
    {category:'homework', title:'作業', eventDate:'2026-12-15', detail:'不顯示詳情'},
    {category:'exam', title:'考試', eventDate:'2026-12-22'},
    {category:'homework', title:'下週以後', eventDate:'2026-12-23'},
    {category:'materials', title:'攜帶用品', eventDate:'2026-12-16'},
    {category:'other', title:'本週公告', entryDate:'2026-12-08'},
    {category:'other', title:'過期公告', entryDate:'2026-12-07'},
  ];
  assert.deepEqual(homepageEntries(entries, today, () => false), {upcoming:[], notices:[]});
  const guest = homepageEntries(entries, today, id => id === 'contact');
  assert.deepEqual(guest.upcoming.map(item => item.title), ['攜帶用品']);
  assert.deepEqual(guest.notices.map(item => item.title), ['本週公告']);
  const parent = homepageEntries(entries, today, () => true);
  assert.deepEqual(parent.upcoming.map(item => item.title), ['作業', '攜帶用品', '考試']);
  assert.equal(parent.upcoming[0].detail, undefined);
});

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
  assert.match(readFileSync('.firebase/class-accounts-hosting/platform-entry.js', 'utf8'), /back.textContent = '回班級首頁'/);
  assert.match(readFileSync('.firebase/class-accounts-hosting/roles/index.html', 'utf8'), /href="\/">回班級首頁<\/a>/);
  for (const [path, platform] of [['/index.html', 'home'], ['/roles/index.html', 'role']]) {
    const index = readFileSync('.firebase/class-accounts-hosting' + path, 'utf8');
    assert.ok(index.includes('data-class-nav="' + platform + '"'));
    assert.match(index, /<header class="(?:site-header|topbar)" data-class-toolbar>/);
    assert.ok(index.includes('src="/class-navigation.js"'));
    assert.ok(index.includes('href="/class-topic.css"'));
    assert.ok(index.includes('data-topic-hero="' + platform + '"'));
  }
  const home = readFileSync('.firebase/class-accounts-hosting/index.html', 'utf8');
  assert.match(home, /href="\/class-home.css"/);
  assert.match(home, /class="home-overview"[\s\S]*?id="features"[\s\S]*?id="today-panel"/);
  assert.match(home, /id="roster-page" hidden[\s\S]*?<h1>學生名單<\/h1>[\s\S]*?id="roster-rows"/);
  assert.match(readFileSync('.firebase/class-accounts-hosting/class-navigation.js', 'utf8'),
    /account\?\.admin.*portalPath\('roster'\)/);
  for (const platform of platforms) {
    const url = platformPath(platform, true);
    assert.equal(url, '/platforms/' + platform + '/');
    assert.equal(portalPath(platform), '/?platform=' + platform);
    const index = readFileSync('.firebase/class-accounts-hosting' + url + 'index.html', 'utf8');
    assert.ok(index.includes('data-platform="' + platform + '"'));
    assert.ok(index.includes('src="/platform-entry.js"'));
    assert.ok(index.includes('data-class-nav="' + platform + '"'));
    assert.match(index, /<header class="(?:site-header|topbar)" data-class-toolbar>/);
    assert.ok(index.includes('src="/class-navigation.js"'));
    assert.ok(index.includes('data-topic-hero="' + platform + '"'));
  }
  const awardPage = readFileSync('.firebase/class-accounts-hosting/platforms/award/index.html', 'utf8');
  assert.match(awardPage, /data-topic-hero="award"[\s\S]*?<nav id="nav"[\s\S]*?<div id="roster"/);
  const attendanceRoot = '.firebase/class-accounts-hosting/platforms/attendance/';
  const attendancePage = readFileSync(attendanceRoot + 'index.html', 'utf8');
  assert.doesNotMatch(attendancePage, /class="sidebar"|id="(?:roster|daily)-nav"/);
  assert.match(attendancePage, /<header class="topbar" data-class-toolbar>[\s\S]*?id="sign-out"[\s\S]*?<\/header>/);
  assert.doesNotMatch(readFileSync(attendanceRoot + 'app.js', 'utf8'), /'(?:roster|daily)-nav'/);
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

test('the central award build includes the current ledger and uses stable IDs for drafts', async () => {
  const output = '.firebase/class-accounts-hosting';
  const award = output + '/platforms/award';
  assert.match(readFileSync(award + '/store.js', 'utf8'), /data-platform="award"/);
  assert.match(readFileSync(award + '/app.js', 'utf8'), /location\.replace\('\/\?platform=award'\)/);
  assert.match(readFileSync(award + '/index.html', 'utf8'), /匯出 CSV/);
  const {personalDrafts} = await import(pathToFileURL(resolve(output, 'platform-records.js')));
  const snapshot = (id, data) => ({id, data:() => data});
  const pupil = {id:'seat-1', seat:'1', name:'原學生'};
  const newer = {id:'student-successor123456', seat:'1', name:'原學生'};
  const appRoster = {active:{'seat-1':{name:'原學生', seat:1}}, archived:{}};
  const base = [snapshot('seat-1', {name:'原學生', seat:1, points:6})];
  const journal = [
    snapshot('event', {version:2, delta:2, participants:{'seat-1':{name:'原學生', seat:1}},
      createdAt:{toMillis:() => 10}})
  ];
  const sdk = {
    collection: (_, ...path) => path.at(-1),
    doc: (_, ...path) => path.at(-1),
    query: value => value,
    orderBy: () => {},
    getDocsFromServer: async name => ({docs:name === 'students' ? base : journal}),
    getDocFromServer: async () => snapshot('roster', appRoster),
  };
  assert.deepEqual(await personalDrafts(sdk, {}, 'teacher', 'award', [pupil]), {'seat-1':'目前點數：8 點'});
  assert.deepEqual(await personalDrafts(sdk, {}, 'teacher', 'award', [newer]), {'student-successor123456':''});
});
