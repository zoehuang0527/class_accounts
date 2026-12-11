import assert from 'node:assert/strict';
import test from 'node:test';
import { bySeat, projectGrades } from '../public/student-links.js';
import { initializeApp, deleteApp } from 'firebase/app';
import {
  collection, connectFirestoreEmulator, deleteDoc, doc, getDocFromServer, getDocsFromServer, getFirestore,
  serverTimestamp, setDoc, Timestamp, updateDoc, writeBatch,
} from 'firebase/firestore';

const project = 'demo-class-accounts';
const target = process.env.FIRESTORE_EMULATOR_HOST;
if (!target || !/^(127\.0\.0\.1|localhost):\d+$/.test(target)) throw new Error('Run only in the local Firestore emulator.');
const [host, port] = target.split(':');
const apps = [];
const empty = {student: '', parent1: '', parent2: ''};
const denied = promise => assert.rejects(promise, {code: 'permission-denied'});
function user(uid, guest = false) {
  const app = initializeApp({projectId: project, apiKey: 'test'}, uid);
  apps.push(app);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, host, Number(port), guest ? {} : {mockUserToken: {
    sub: uid, email: uid + '@example.test', email_verified: true, firebase: {sign_in_provider: 'google.com'},
  }});
  return db;
}
async function seed(path, fields) {
  const response = await fetch('http://' + target + '/v1/projects/' + project + '/databases/(default)/documents/' + path, {
    method:'PATCH', headers: {Authorization:'Bearer owner', 'content-type':'application/json'},
    body: JSON.stringify({fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, {stringValue:value}]))}),
  });
  assert.ok(response.ok, await response.text());
}
const profile = (db, id) => doc(db, 'students', id);
const application = (db, uid) => doc(db, 'applications', uid);
const slot = (db, seat) => doc(db, 'rosterSlots', seat);
const quota = (db, id) => doc(db, 'studentAccounts', id);
const score = (db, id) => doc(db, 'students', id, 'records', 'score');
const post = db => doc(db, 'sharedPosts', 'test-post');
const board = db => doc(db, 'classRoleBoards', 'current');
const policy = () => Object.fromEntries(['guest', 'parent', 'student'].map(role => [role, Object.fromEntries(
  ['contact', 'score', 'homework', 'messageboard', 'attendance', 'award', 'chart', 'role'].map(id => [id, false]),
)]));
const claim = (db, uid, seat, role) => setDoc(application(db, uid), {
  name: uid, seat, role, email: uid + '@example.test', childName: role === 'parent' ? 'Child' : '',
  status: 'pending', createdAt: serverTimestamp(),
});
async function review(db, uid, studentId, next) {
  const current = (await getDocFromServer(application(db, uid))).data();
  const limit = (await getDocFromServer(quota(db, studentId))).data() || empty;
  const field = current.role === 'parent' ? (limit.parent1 ? 'parent2' : 'parent1') : 'student';
  const event = doc(collection(db, 'reviewEvents'));
  const batch = writeBatch(db);
  batch.set(quota(db, studentId), {...limit, [field]: next === 'approved' ? uid : ''});
  batch.set(event, {uid, name: current.name, before: current.status, after: next,
    previousStudent: current.studentId || '', studentId, actor: 'admin@example.test', at: serverTimestamp()});
  batch.update(application(db, uid), {status: next, studentId, reviewEvent: event.id});
  return batch.commit();
}

test('platform access follows the pupil through a swap, archive and reuse', async () => {
  try {
    await seed('admins/admin@example.test', {});
    await seed('students/seat-1', {name:'Original', seat:'1'});
    await seed('students/seat-2', {name:'Seatmate', seat:'2'});
    await seed('students/seat-3', {name:'', seat:'3'});
    await seed('sharedPosts/test-post', {body:'Approved readers only'});
    const admin = user('admin');
    const guest = user('guest', true);
    const parent = user('parent');
    const pending = user('pending');
    const newStudent = user('replacement');
    const permissions = policy();
    permissions.guest.contact = true;
    permissions.parent.messageboard = permissions.parent.score = permissions.parent.role = true;
    permissions.student.score = true;
    await setDoc(doc(admin, 'settings', 'permissions'), permissions);
    await setDoc(doc(admin, 'entries', 'notice'), {title:'班級通知'});
    assert.equal((await getDocFromServer(doc(guest, 'entries', 'notice'))).data().title, '班級通知');
    await denied(getDocFromServer(post(guest)));
    await denied(getDocFromServer(board(guest)));
    await claim(parent, 'parent', '1', 'parent');
    await claim(pending, 'pending', '2', 'student');
    await denied(getDocFromServer(post(pending)));
    await review(admin, 'parent', 'seat-1', 'approved');
    await setDoc(score(admin, 'seat-1'), {text:'Original score', updatedAt:serverTimestamp()});
    await denied(setDoc(doc(admin, 'scoreManualItems', 'stale-client'), {scores:{'1':9000}}));
    await setDoc(doc(admin, 'scoreManualItems', 'teacher'), {studentScores:{'seat-1':9000,'seat-2':8000}});
    await denied(updateDoc(doc(admin, 'scoreManualItems', 'teacher'), {scores:{'1':9900}}));
    await setDoc(doc(admin, 'entries', 'exam'), {category:'exam', eventDate:'2026-12-09'});
    await setDoc(doc(admin, 'scoreContactProgress', 'exam'), {studentScores:{'seat-1':9000}});
    await setDoc(doc(admin, 'scoreArchives', 'contact_exam'), {
      id:'exam', source:'contact', studentScores:{'seat-1':9000}, studentStatuses:{},
    });
    const restore = writeBatch(admin);
    restore.set(doc(admin, 'scoreManualItems', 'restored_contact_exam'), {
      studentScores:{'seat-1':9000}, studentStatuses:{}, scores:{}, statuses:{},
    });
    restore.delete(doc(admin, 'scoreArchives', 'contact_exam'));
    await restore.commit();
    await denied(getDocsFromServer(collection(parent, 'scoreManualItems')));
    assert.equal((await getDocFromServer(score(parent, 'seat-1'))).data().text, 'Original score');
    await denied(getDocFromServer(score(parent, 'seat-2')));
    assert.ok((await getDocFromServer(post(parent))).exists());

    const swap = writeBatch(admin);
    for (const [id, before, after] of [['seat-1','1','2'], ['seat-2','2','1']]) {
      const event = doc(collection(admin, 'rosterEvents'));
      swap.update(profile(admin, id), {seat:after, moveEvent:event.id});
      swap.set(event, {kind:'move', studentId:id, before, after, actor:'admin@example.test', at:serverTimestamp()});
      swap.set(slot(admin, after), {studentId:id, changedAt:serverTimestamp(), claimAfter:serverTimestamp()});
    }
    await swap.commit();
    assert.equal((await getDocFromServer(profile(admin, 'seat-1'))).data().seat, '2');
    async function projectedScores() {
      const scores = (await getDocFromServer(doc(admin, 'scoreManualItems', 'teacher'))).data();
      const roster = (await getDocsFromServer(collection(admin, 'students'))).docs;
      return projectGrades(scores, bySeat(roster.map(item => ({id:item.id, ...item.data()})))).scores;
    }
    assert.deepEqual(await projectedScores(), {'1':8000, '2':9000});
    assert.equal((await getDocFromServer(score(parent, 'seat-1'))).data().text, 'Original score');
    await denied(review(admin, 'pending', 'seat-1', 'approved'));

    const archive = doc(collection(admin, 'studentArchives'));
    const preserved = (await getDocFromServer(score(admin, 'seat-1'))).data();
    const original = (await getDocFromServer(application(admin, 'parent'))).data();
    const archiveBatch = writeBatch(admin);
    archiveBatch.set(archive, {studentId:'seat-1', seat:'2', name:'Original', records:{score:preserved},
      applications:{parent:original}, assignments:{}, actor:'admin@example.test', at:serverTimestamp()});
    archiveBatch.delete(score(admin, 'seat-1'));
    archiveBatch.set(quota(admin, 'seat-1'), empty);
    archiveBatch.update(application(admin, 'parent'), {status:'archived', archiveId:archive.id});
    archiveBatch.update(profile(admin, 'seat-1'), {name:'', resetAt:serverTimestamp(), archiveId:archive.id});
    archiveBatch.set(slot(admin, '2'), {studentId:'', changedAt:serverTimestamp(), claimAfter:serverTimestamp()});
    await archiveBatch.commit();
    await denied(getDocFromServer(doc(parent, archive.path)));
    await denied(getDocFromServer(post(parent)));

    const cutoff = (await getDocFromServer(slot(admin, '2'))).data().claimAfter;
    const replacementId = 'student-abcdefghijklmnopqrst';
    await claim(newStudent, 'replacement', '2', 'student');
    const enroll = writeBatch(admin);
    enroll.set(profile(admin, replacementId), {name:'New pupil', seat:'2', createdAt:serverTimestamp()});
    enroll.set(slot(admin, '2'), {studentId:replacementId, changedAt:serverTimestamp(), claimAfter:cutoff});
    await enroll.commit();
    await denied(updateDoc(profile(admin, 'seat-1'), {name:'Someone else'}));
    await review(admin, 'replacement', replacementId, 'approved');
    assert.equal((await getDocFromServer(score(newStudent, replacementId))).exists(), false);
    assert.deepEqual(await projectedScores(), {'1':8000});
    await setDoc(score(admin, replacementId), {text:'Replacement score', updatedAt:serverTimestamp()});
    assert.equal((await getDocFromServer(score(newStudent, replacementId))).data().text, 'Replacement score');
    await denied(getDocFromServer(score(parent, replacementId)));
    await review(admin, 'replacement', replacementId, 'revoked');
    await denied(getDocFromServer(score(newStudent, replacementId)));

    const firstId = 'student-uvwxyzabcdefghijklmn';
    const first = writeBatch(admin);
    first.set(profile(admin, firstId), {name:'First occupant', seat:'3', createdAt:serverTimestamp()});
    first.set(slot(admin, '3'), {studentId:firstId, changedAt:serverTimestamp(), claimAfter:Timestamp.fromMillis(0)});
    await first.commit();
    const source = doc(admin, 'entries', 'cleanup');
    const progress = doc(admin, 'scoreContactProgress', source.id);
    const scoreArchive = doc(admin, 'scoreArchives', 'contact_' + source.id);
    const homework = doc(admin, 'homeworkContactProgress', source.id);
    const homeworkArchive = doc(admin, 'homeworkArchives', 'contact_' + source.id);
    const homeworkData = {studentScores:{}, studentStatuses:{'seat-2':'late'}};
    const scoreData = {studentScores:{'seat-2':7200}, studentStatuses:{}};
    await setDoc(source, {category:'homework', eventDate:'2026-12-09'});
    await setDoc(homework, homeworkData);
    await setDoc(homeworkArchive, {id:source.id, source:'contact', ...homeworkData});
    await updateDoc(source, {category:'exam'});
    await setDoc(progress, scoreData);
    await setDoc(scoreArchive, {id:source.id, source:'contact', ...scoreData});
    await denied(deleteDoc(source));
    await denied(deleteDoc(progress));
    const partial = writeBatch(admin);
    partial.delete(source);
    partial.delete(progress);
    await denied(partial.commit());

    const related = [progress, scoreArchive, homework, homeworkArchive];
    for (const ref of [source, ...related]) assert.ok((await getDocFromServer(ref)).exists());
    const cleanup = writeBatch(admin);
    for (const ref of [source, ...related]) cleanup.delete(ref);
    await cleanup.commit();
    for (const ref of [source, ...related]) assert.equal((await getDocFromServer(ref)).exists(), false);
    await denied(setDoc(progress, scoreData));
    assert.equal((await getDocFromServer(doc(admin, 'scoreManualItems', 'teacher'))).exists(), true);
  } finally {
    await Promise.all(apps.splice(0).map(deleteApp));
  }
});


test('attendance drafts require the central admin and a named student with a valid leave type', async () => {
  try {
    await seed('admins/roll@example.test', {});
    await seed('admins/other-roll@example.test', {});
    await seed('students/seat-36', {name: 'Named student', seat: '36'});
    const teacher = user('roll');
    const other = user('other-roll');
    const parent = user('non-admin');
    const path = ['users', 'roll', 'days', '2026-12-11', 'attendance', 'seat-36'];
    const leave = {name: 'Named student', seat: '36', status: 'leave', leaveType: '病'};
    const day = doc(teacher, ...path.slice(0, 4));
    const firstMark = writeBatch(teacher);
    firstMark.set(day, {students: {'seat-36': {name: leave.name, seat: leave.seat}}});
    firstMark.set(doc(teacher, ...path), leave);
    await firstMark.commit();
    await denied(getDocFromServer(doc(other, ...path)));
    await denied(getDocFromServer(doc(parent, ...path)));
    await denied(setDoc(doc(parent, ...path), leave));
    await denied(setDoc(doc(teacher, ...path), {...leave, leaveType: ''}));
    await denied(setDoc(doc(teacher, ...path), {...leave, seat: '35'}));
    await setDoc(doc(teacher, ...path), {...leave, status: 'present', leaveType: '',
      bulkId: '1c51c6a7-8f8f-47ad-ace9-c86d81d73bc5'});
    await setDoc(doc(teacher, ...path), leave);
  } finally {
    await Promise.all(apps.splice(0).map(deleteApp));
  }
});
