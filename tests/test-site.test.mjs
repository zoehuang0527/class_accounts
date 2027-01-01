import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as sdk from 'firebase/firestore';
import { deleteApp, initializeApp } from 'firebase/app';
import { prefix, scopedReferences } from '../testing/firestore-scope.js';
import { openTestReset } from '../testing/reset.js';
import { schoolTermStorage } from '../public/school-term-storage.js';
import { termContext, termPath } from '../public/school-terms.js';
import { dateInTaipei } from '../public/homepage.js';
import { readSemesterSources } from '../public/semester-summary.js';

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

test('opening a term preserves bindings, separates the four tools, and keeps prior records readable', async () => {
  const admin = session('admin');
  const parent = session('term-parent');
  const {db} = admin;
  const calendar = schoolTermStorage(store, db);
  const get = (database, path) => sdk.getDocFromServer(store.doc(database, ...path));
  const put = (path, data, database = db) => sdk.setDoc(store.doc(database, ...path), data);
  const denied = promise => assert.rejects(promise, {code:'permission-denied'});
  const today = dateInTaipei();
  const start = today;
  const end = dateInTaipei(Date.now() + 30 * 86400000);
  const values = new Map(Object.entries({label:'新學期演練', start, end}));
  const published = (id, feature) => ['students', id, 'records', feature];
  const features = ['score', 'homework', 'attendance', 'award'];
  const grade = ['scoreManualItems', 'exam'];
  const homework = ['homeworkManualItems', 'homework'];
  const day = ['users', 'admin', 'days', today];
  const attendance = [...day, 'attendance', 'seat-1'];
  const awardRoster = ['classrooms', 'admin', 'settings', 'roster'];
  const award = ['classrooms', 'admin', 'adjustments', '12345678-1234-1234-1234-123456789012'];
  const student = {seat:'1', name:'測試學生 1'};
  const awardData = {version:2, delta:5, reason:'開學演練', participants:{'seat-1':{...student, seat:1}},
    createdAt:sdk.serverTimestamp()};
  try {
    const profile = store.doc(db, 'applications', 'term-parent');
    const name = documents.slice(documents.indexOf('projects/')) + '/' + profile.path;
    const write = await fetch(documents + ':commit', {method:'POST', headers, body:JSON.stringify({writes:[{update:{
      name, fields:{role:{stringValue:'parent'}, status:{stringValue:'approved'},
        studentId:{stringValue:'seat-1'}, seat:{stringValue:'1'}, createdAt:{timestampValue:new Date().toISOString()}}
    }}]})});
    assert.ok(write.ok);
    const examData = {title:'既有考試', examDate:today, scores:{}, statuses:{}};
    const taskData = {title:'既有作業', dueDate:today, statuses:{}};
    const attendanceData = {...student, status:'present', leaveType:''};
    await Promise.all([
      put(grade, examData), put(homework, taskData), put(day, {students:{'seat-1':student}}),
      put(awardRoster, {active:{'seat-1':{...student, seat:1}}, archived:{}}),
      ...features.map(feature => put(published('seat-1', feature), {text:'舊' + feature, updatedAt:sdk.serverTimestamp()})),
    ]);
    await Promise.all([put(attendance, attendanceData), put(award, awardData)]);
    await denied(schoolTermStorage(store,parent.db).open(values,'legacy'));
    const term = await calendar.open(values,'legacy');
    const scoped = (...parts) => termPath(term.id,...parts);
    assert.equal((await calendar.read()).active,term.id);
    assert.equal(termContext(await calendar.read(),'legacy').writable,false);
    assert.ok((await calendar.roster('legacy')).some(row => row.id === 'seat-1' && row.name === student.name));
    assert.equal((await get(parent.db,['applications','term-parent'])).data().studentId,'seat-1');
    for (const path of [grade, homework, attendance, award]) {
      assert.ok((await get(db,path)).exists(),path.join('/'));
      assert.equal((await get(db,scoped(...path))).exists(),false,path.join('/'));
    }
    await Promise.all([
      denied(put(grade,{title:'不得更改'})), denied(put(homework,{title:'不得更改'})),
      denied(put(attendance,attendanceData)), denied(put([...award.slice(0,-1),'12345678-1234-1234-1234-123456789013'],awardData)),
      denied(put(published('seat-1','score'),{text:'不得更改',updatedAt:sdk.serverTimestamp()})),
      denied(sdk.deleteDoc(store.doc(db,...published('seat-1','score')))),
      put(scoped(...grade), {...examData,title:'新學期考試'}),
      put(scoped(...homework), {...taskData,title:'新學期作業'}),
      put(scoped(...day), {students:{'seat-1':student}}),
      put(scoped(...awardRoster), {active:{'seat-1':{...student, seat:1}}, archived:{}}),
    ]);
    await Promise.all([put(scoped(...attendance),attendanceData),put(scoped(...award),awardData)]);
    for (const feature of features) {
      const path = published('seat-1',feature);
      assert.equal((await get(parent.db,path)).data().text,'舊'+feature);
      assert.equal((await get(parent.db,scoped(...path))).exists(),false);
      await put(scoped(...path),{text:'新'+feature,updatedAt:sdk.serverTimestamp()});
      assert.equal((await get(parent.db,scoped(...path))).data().text,'新'+feature);
      await denied(get(parent.db,scoped(...published('seat-2',feature))));
    }
    await denied(get(parent.db,scoped(...grade)));
    await assert.rejects(calendar.open(values,'legacy'), /學期已變更/);
    const sources = await readSemesterSources(store,db,'admin',{start,through:today},await calendar.read());
    assert.deepEqual(sources.homework.map(item=>item.title),['新學期作業']);
    assert.deepEqual(sources.score.map(item=>item.title),['新學期考試']);
    assert.equal(sources.attendance.length,1);
    assert.equal(sources.award.length,1);

    const reset = openTestReset(store,db,{uid:'admin'});
    const plan = await reset.preview();
    assert.ok(plan.some(item=>item.path===scoped(...award).join('/')));
    assert.ok(plan.some(item=>item.path==='settings/termCalendar'));
    await reset.reset(plan,()=>{});
    assert.equal((await calendar.read()).active,'legacy');
    assert.ok((await reset.preview()).every(item => item.restored));
  } finally {
    await Promise.all([deleteApp(admin.app),deleteApp(parent.app)]);
  }
});
