import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as sdk from 'firebase/firestore';
import { deleteApp, initializeApp } from 'firebase/app';
import { prefix, scopedReferences } from '../testing/firestore-scope.js';
import { openTestReset } from '../testing/reset.js';

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
assert.match(emulator ?? '', /^127\.0\.0\.1:\d+$/);
const project = 'demo-class-accounts-qa-local';
const [host, port] = emulator.split(':');
const store = {...sdk, ...scopedReferences(sdk)};
const documents = 'http://' + emulator + '/v1/projects/' + project + '/databases/(default)/documents';
const headers = {authorization:'Bearer owner', 'content-type':'application/json'};

test('QA includes the current class design and its own environment marker', () => {
  const site = '.firebase/class-accounts-testing/site';
  const home = readFileSync(site + '/index.html', 'utf8');
  assert.match(home, /data-class-test data-class-nav="home"/);
  assert.match(home, /href="\/class-home.css"/);
  assert.match(home, /src="\/testing\/test-site.js"/);
  const attendance = readFileSync(site + '/platforms/attendance/index.html', 'utf8');
  assert.match(attendance, /data-class-test data-class-nav="attendance"/);
  assert.match(attendance, /data-class-toolbar/);
  assert.doesNotMatch(attendance, /class="sidebar"|https:\/\/class-accounts-zoe-20261206\.web\.app/);
});

function session(id) {
  const app = initializeApp({projectId: project, apiKey: 'test'}, id);
  const db = sdk.getFirestore(app);
  sdk.connectFirestoreEmulator(db, host, Number(port), {mockUserToken: {
    sub:id, email:id + '@example.test', email_verified:true, firebase:{sign_in_provider:'google.com'},
  }});
  return {app, db};
}

async function seed(path) {
  const response = await fetch(documents + '/' + path, {method:'PATCH', headers,
    body:JSON.stringify({fields:{marker:{stringValue:'fixture'}}})});
  assert.ok(response.ok, await response.text());
}

test('preview and reset use the QA namespace, protect concurrent edits and restore the baseline', async () => {
  const admin = session('admin');
  const visitor = session('visitor');
  const {db} = admin;
  const paths = [
    'entries/test', 'scoreManualItems/test', 'homeworkArchives/test', 'posts/test',
    'posts/test/replies/test', 'posts/test/replyAccounts/test', 'posts/test/boardDeletedReplies/test',
    'classRoleBoards/current', 'classShared/chart', 'users/admin/charts/classroom',
    'users/admin/days/2026-12-04/attendance/seat-1', 'users/admin/days/2026-12-04/attendanceChanges/test',
    'classrooms/admin/adjustments/test', 'students/seat-1/records/homework',
    'students/seat-1/semesterDrafts/term', 'students/seat-1/semesterSummaries/term',
    'students/seat-1/semesterSummaries/term/sections/score',
    'applications/visitor/previous/test', 'studentArchives/test',
  ];
  const raw = path => store.doc(db, path).path;
  try {
    await Promise.all([...paths.map(path => seed(raw(path))), seed(prefix + 'admins/admin@example.test'),
      seed('students/existing'), seed('classes/old/attendance/existing')]);
    const extra = Array.from({length:200}, (_, index) => 'entries/notice-' + index);
    const writes = extra.map(path => ({update:{name:documents.slice(documents.indexOf('projects/')) + '/' + raw(path), fields:{}}}));
    const seeded = await fetch(documents + ':commit', {method:'POST', headers, body:JSON.stringify({writes})});
    assert.ok(seeded.ok, await seeded.text());
    const service = openTestReset(store, db, {uid:'admin'});
    await assert.rejects(openTestReset(store, visitor.db, {uid:'visitor'}).preview(), {code:'permission-denied'});
    const original = await service.preview();
    assert.deepEqual(original.map(item => item.path).sort(), [...paths, ...extra].sort());
    await store.setDoc(store.doc(db, 'entries', 'race'), {title:'created after preview'});
    await assert.rejects(service.reset(original, () => {}), /請重新預覽/);
    assert.equal((await service.preview()).length, paths.length + extra.length + 1);
    const cleared = [];
    await service.reset(await service.preview(), done => { cleared.push(done); });
    assert.deepEqual(cleared, [200, paths.length + extra.length + 1]);
    const after = await service.preview();
    assert.equal(after.length, 37);
    assert.ok(after.every(item => item.restored));
    const roster = await store.getDocsFromServer(store.collection(db, 'students'));
    assert.equal(roster.size, 36);
    assert.equal((await store.getDocFromServer(store.doc(db, 'students/seat-1'))).data().name, '測試學生 1');
    const permissions = (await store.getDocFromServer(store.doc(db, 'settings/permissions'))).data();
    assert.equal(permissions.guest.score, false);
    assert.equal(permissions.guest.semester, false);
    assert.equal(permissions.student.semester, true);
    assert.ok(Object.values(permissions.parent).every(Boolean));
    assert.ok((await store.getDocFromServer(store.doc(db, 'admins/admin@example.test'))).exists());
    for (const path of ['students/existing', 'classes/old/attendance/existing']) {
      const result = await fetch(documents + '/' + path, {headers});
      assert.ok(result.ok);
    }
  } finally {
    await Promise.all([deleteApp(admin.app), deleteApp(visitor.app)]);
  }
});
