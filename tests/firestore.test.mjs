import assert from 'node:assert/strict';
import test from 'node:test';
import { bySeat, projectGrades } from '../public/student-links.js';
import { semesterStorage } from '../public/semester-storage.js';
import { initializeApp, deleteApp } from 'firebase/app';
import * as firestore from 'firebase/firestore';
import {
  collection, collectionGroup, connectFirestoreEmulator, deleteDoc, doc, getDocFromServer, getDocsFromServer, getFirestore,
  query, serverTimestamp, setDoc, Timestamp, updateDoc, where, writeBatch,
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
    body: JSON.stringify({fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value instanceof Date ? {timestampValue: value.toISOString()} : {stringValue:value}]))}),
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
const summaryId = '2026-09-01_2027-01-31';
const summaryCollection = (db, id) => collection(db, 'students', id, 'semesterSummaries');
const summary = (db, id) => doc(summaryCollection(db, id), summaryId);
const summarySection = (db, id, section) => doc(db, 'students', id, 'semesterSummaries', summaryId, 'sections', section);
const semesterDraft = (db, id) => doc(db, 'students', id, 'semesterDrafts', summaryId);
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
  const field = current.role === 'parent'
    ? (limit.parent1 && limit.parent1 !== uid ? 'parent2' : 'parent1')
    : 'student';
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
    await denied(getDocFromServer(profile(guest, 'seat-1')));
    await claim(parent, 'parent', '1', 'parent');
    await claim(pending, 'pending', '2', 'student');
    await denied(getDocFromServer(post(pending)));
    await denied(getDocFromServer(profile(parent, 'seat-1')));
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
    assert.equal((await getDocFromServer(profile(parent, 'seat-1'))).data().name, 'Original');
    await denied(getDocFromServer(profile(parent, 'seat-2')));
    await denied(getDocsFromServer(collection(parent, 'students')));
    await denied(getDocFromServer(score(parent, 'seat-2')));
    assert.ok((await getDocFromServer(post(parent))).exists());

    for (const id of ['seat-1', 'seat-2']) {
      const publication = writeBatch(admin);
      publication.set(summary(admin, id), {label:'第一學期', start:'2026-09-01', end:'2027-01-31', through:'2026-12-15', updatedAt:serverTimestamp()});
      for (const section of ['score', 'homework', 'award', 'dailyComment', 'learningComment']) {
        publication.set(summarySection(admin, id, section), {text: section + ' for ' + id});
      }
      await publication.commit();
    }
    await denied(getDocFromServer(summarySection(parent, 'seat-1', 'score')));
    permissions.parent.semester = true;
    permissions.student.semester = true;
    await setDoc(doc(admin, 'settings', 'permissions'), permissions);
    const service = semesterStorage(firestore, admin);
    const period = {id:summaryId, label:'第一學期', start:'2026-09-01', end:'2027-01-31', through:'2026-12-15'};
    const row = {student:{id:'seat-1', name:'Original', seat:'1'},
      published:(await getDocFromServer(summary(admin, 'seat-1'))).data(), includeComments:true,
      comments:{dailyComment:'Draft', learningComment:'New feedback'},
      sections:{score:'score for seat-1', homework:'homework for seat-1', award:'award for seat-1'}};
    row.draft = await service.saveDraft(period, row);
    assert.equal((await getDocFromServer(semesterDraft(admin, 'seat-1'))).data().dailyComment, 'Draft');
    await denied(getDocFromServer(semesterDraft(parent, 'seat-1')));
    assert.equal((await getDocsFromServer(summaryCollection(parent, 'seat-1'))).size, 1);
    await denied(getDocsFromServer(summaryCollection(parent, 'seat-2')));
    await denied(getDocFromServer(summary(guest, 'seat-1')));
    await denied(getDocFromServer(summary(pending, 'seat-1')));
    assert.equal((await getDocFromServer(summarySection(parent, 'seat-1', 'score'))).data().text, 'score for seat-1');
    for (const section of ['homework', 'award', 'dailyComment', 'learningComment']) {
      await denied(getDocFromServer(summarySection(parent, 'seat-1', section)));
    }
    permissions.parent.homework = true;
    await setDoc(doc(admin, 'settings', 'permissions'), permissions);
    assert.equal((await getDocFromServer(summarySection(parent, 'seat-1', 'learningComment'))).data().text, 'learningComment for seat-1');
    const saved = await service.write(period, row);
    const draftOnlyId = '2026-02-01_2026-06-30';
    await service.saveDraft({id:draftOnlyId}, {...row, draft:undefined,
      comments:{dailyComment:'Draft-only feedback', learningComment:''}});
    assert.equal(saved.draft.learningComment, 'New feedback');
    assert.equal((await getDocFromServer(summarySection(parent, 'seat-1', 'learningComment'))).data().text, 'New feedback');
    await assert.rejects(service.write(period, row), /重新預覽/);
    await denied(getDocFromServer(summarySection(parent, 'seat-2', 'learningComment')));
    await denied(setDoc(summarySection(parent, 'seat-1', 'score'), {text:'unauthorized'}));
    await denied(setDoc(summarySection(admin, 'seat-1', 'score'), {text:'requires publication'}));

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
    await denied(getDocFromServer(summarySection(parent, 'seat-1', 'score')));
    assert.ok((await getDocFromServer(summary(admin, 'seat-1'))).exists());
    const archivedTerms = await service.readArchivedTerms('seat-1');
    assert.equal(archivedTerms.length, 2);
    assert.equal(archivedTerms[0].sections.learningComment, 'New feedback');
    assert.equal(archivedTerms[0].draft.learningComment, 'New feedback');
    assert.equal(archivedTerms[1].id, draftOnlyId);
    assert.equal(archivedTerms[1].published, undefined);
    assert.equal(archivedTerms[1].draft.dailyComment, 'Draft-only feedback');
    await denied(getDocsFromServer(collection(parent, 'students', 'seat-1', 'semesterDrafts')));
    assert.deepEqual(await service.readArchivedTerms('seat-3'), []);
    await denied(getDocFromServer(doc(parent, archive.path)));
    await denied(getDocFromServer(profile(parent, 'seat-1')));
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
    assert.equal((await getDocsFromServer(summaryCollection(newStudent, replacementId))).size, 0);
    await denied(getDocFromServer(summarySection(newStudent, 'seat-1', 'score')));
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
    const today = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Taipei', dateStyle: 'short'}).format(new Date());
    const path = ['users', 'roll', 'days', today, 'attendance', 'seat-36'];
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

test('central accounts enforce messageboard membership, privacy and ownership on writes', async () => {
  const original = (db, id) => doc(db, 'posts', id);
  const shared = (db, id) => doc(db, 'sharedPosts', id);
  const response = (db, id, replyId) => doc(db, 'posts', id, 'replies', replyId);
  const responseAccount = (db, id, replyId) => doc(db, 'posts', id, 'replyAccounts', replyId);
  const identity = uid => ({uid, email: uid + '@example.test'});

  function publish(db, uid, id, {hidden = false, anonymous = false} = {}) {
    const message = {body: 'Original', tag: '班務', author: '同學', anonymous, createdAt: serverTimestamp()};
    const batch = writeBatch(db);
    batch.set(original(db, id), {...message, ...identity(uid), hidden});
    if (!hidden) batch.set(shared(db, id), {...message, author: anonymous ? '匿名同學' : message.author});
    return batch.commit();
  }

  function reply(db, uid, id, replyId) {
    const batch = writeBatch(db);
    batch.set(response(db, id, replyId), {body: 'Reply', author: '同學', createdAt: serverTimestamp()});
    batch.set(responseAccount(db, id, replyId), identity(uid));
    return batch.commit();
  }

  function edit(db, id, body) {
    const batch = writeBatch(db);
    batch.update(original(db, id), {body});
    batch.update(shared(db, id), {body});
    return batch.commit();
  }

  const archive = (db, id) => doc(db, 'boardDeletedPosts', id);
  const archivedReply = (db, id, replyId) => doc(db, 'posts', id, 'boardDeletedReplies', replyId);

  async function remove(db, uid, id, sourceDb = db) {
    // Use the same snapshot fields a permitted author reads before deleting.
    const source = (await getDocFromServer(original(sourceDb, id))).data();
    const batch = writeBatch(db);
    batch.set(archive(db, id), {original:source, createdAt:source.createdAt, deletedAt:serverTimestamp()});
    batch.set(original(db, id), {uid, deleted: true});
    batch.delete(shared(db, id));
    return batch.commit();
  }


  try {
    await seed('admins/admin@example.test', {});
    await seed('students/seat-30', {name:'Board student', seat:'30'});
    const admin = user('admin');
    const author = user('board-author');
    const peer = user('board-peer');
    const pending = user('board-pending');
    const guest = user('board-guest', true);
    const permissions = policy();
    permissions.student.messageboard = permissions.parent.messageboard = true;
    const settings = doc(admin, 'settings', 'permissions');
    await setDoc(settings, permissions);
    await claim(author, 'board-author', '30', 'student');
    await claim(peer, 'board-peer', '30', 'parent');
    await claim(pending, 'board-pending', '30', 'parent');
    await review(admin, 'board-author', 'seat-30', 'approved');
    await review(admin, 'board-peer', 'seat-30', 'approved');

    await denied(publish(guest, 'board-guest', 'board-guest-post'));
    await denied(publish(pending, 'board-pending', 'board-pending-post'));
    await publish(author, 'board-author', 'board-anonymous', {anonymous:true});
    await publish(author, 'board-author', 'board-private', {hidden:true, anonymous:true});
    const visible = (await getDocFromServer(shared(peer, 'board-anonymous'))).data();
    assert.equal(visible.author, '匿名同學');
    assert.equal(visible.uid, undefined);
    assert.equal(visible.email, undefined);
    await denied(getDocFromServer(original(peer, 'board-anonymous')));
    await denied(getDocFromServer(original(peer, 'board-private')));
    assert.equal((await getDocFromServer(shared(peer, 'board-private'))).exists(), false);
    assert.equal((await getDocFromServer(original(admin, 'board-private'))).data().uid, 'board-author');

    await reply(peer, 'board-peer', 'board-anonymous', 'peer-reply');
    await denied(reply(author, 'board-author', 'board-anonymous', 'self-reply'));
    await denied(reply(peer, 'board-peer', 'board-private', 'unapproved-reply'));
    await seed('admins/board-peer@example.test', {});
    await reply(peer, 'board-peer', 'board-private', 'private-reply');
    assert.equal((await getDocFromServer(response(author, 'board-private', 'private-reply'))).data().body, 'Reply');
    const revokeAdmin = await fetch('http://' + target + '/v1/projects/' + project +
      '/databases/(default)/documents/admins/board-peer@example.test', {
      method:'DELETE', headers:{Authorization:'Bearer owner'},
    });
    assert.ok(revokeAdmin.ok);
    await denied(getDocFromServer(response(peer, 'board-private', 'private-reply')));
    await denied(reply(peer, 'board-peer', 'board-private', 'after-demotion'));
    assert.ok((await getDocFromServer(shared(peer, 'board-anonymous'))).exists());

    await denied(edit(peer, 'board-anonymous', 'Forbidden'));
    await denied(remove(peer, 'board-peer', 'board-anonymous', author));
    await denied(updateDoc(response(author, 'board-anonymous', 'peer-reply'), {body:'Forbidden'}));
    await denied(deleteDoc(response(author, 'board-anonymous', 'peer-reply')));
    await edit(author, 'board-anonymous', 'Edited');
    assert.equal((await getDocFromServer(shared(peer, 'board-anonymous'))).data().body, 'Edited');
    await updateDoc(response(peer, 'board-anonymous', 'peer-reply'), {body:'Edited reply'});
    assert.equal((await getDocFromServer(response(author, 'board-anonymous', 'peer-reply'))).data().body, 'Edited reply');
    const removedReply = (await getDocFromServer(response(peer, 'board-anonymous', 'peer-reply'))).data();
    const removeReply = writeBatch(peer);
    removeReply.set(archivedReply(peer, 'board-anonymous', 'peer-reply'), {
      original:removedReply, account:identity('board-peer'),
      createdAt:removedReply.createdAt, deletedAt:serverTimestamp()
    });
    removeReply.delete(response(peer, 'board-anonymous', 'peer-reply'));
    removeReply.delete(responseAccount(peer, 'board-anonymous', 'peer-reply'));
    await removeReply.commit();
    assert.equal((await getDocFromServer(response(author, 'board-anonymous', 'peer-reply'))).exists(), false);
    await reply(peer, 'board-peer', 'board-anonymous', 'remaining-reply');

    await updateDoc(settings, {'parent.messageboard': false});
    await denied(getDocFromServer(shared(peer, 'board-anonymous')));
    await denied(reply(peer, 'board-peer', 'board-anonymous', 'after-role-switch'));
    await updateDoc(settings, {'parent.messageboard': true});
    await review(admin, 'board-peer', 'seat-30', 'revoked');
    await denied(getDocFromServer(shared(peer, 'board-anonymous')));
    await denied(updateDoc(response(peer, 'board-anonymous', 'remaining-reply'), {body:'After revocation'}));

    await remove(author, 'board-author', 'board-anonymous');
    assert.equal((await getDocFromServer(shared(author, 'board-anonymous'))).exists(), false);
    await denied(getDocFromServer(response(admin, 'board-anonymous', 'remaining-reply')));
    assert.equal((await getDocFromServer(archive(admin, 'board-anonymous'))).data().original.body, 'Edited');
    assert.equal((await getDocFromServer(archivedReply(admin, 'board-anonymous', 'peer-reply'))).data().original.body, 'Edited reply');
    await denied(getDocFromServer(archive(author, 'board-anonymous')));
    await denied(getDocFromServer(archivedReply(author, 'board-anonymous', 'peer-reply')));
    await denied(deleteDoc(archive(admin, 'board-anonymous')));
    await denied(deleteDoc(archivedReply(admin, 'board-anonymous', 'peer-reply')));
    await denied(deleteDoc(response(admin, 'board-anonymous', 'remaining-reply')));
    const first = Timestamp.fromMillis(0);
    for (const name of ['replies', 'boardDeletedReplies']) {
      const records = query(collectionGroup(admin, name), where('createdAt', '>=', first));
      assert.ok((await getDocsFromServer(records)).size > 0);
      await denied(getDocsFromServer(query(collectionGroup(author, name), where('createdAt', '>=', first))));
    }

    const expired = new Date(Date.now() - 220 * 864e5);
    await seed('boardDeletedPosts/board-anonymous', {deletedAt:expired});
    await seed('posts/board-anonymous/boardDeletedReplies/peer-reply', {deletedAt:expired});
    await denied(deleteDoc(archive(author, 'board-anonymous')));
    await deleteDoc(archivedReply(admin, 'board-anonymous', 'peer-reply'));
    const purge = writeBatch(admin);
    purge.delete(response(admin, 'board-anonymous', 'remaining-reply'));
    purge.delete(responseAccount(admin, 'board-anonymous', 'remaining-reply'));
    await purge.commit();
    await deleteDoc(archive(admin, 'board-anonymous'));
    assert.equal((await getDocFromServer(archive(admin, 'board-anonymous'))).exists(), false);
    await denied(publish(author, 'board-author', 'board-anonymous'));
  } finally {
    await Promise.all(apps.splice(0).map(deleteApp));
  }
});


test('past attendance can only change with an immutable, matching audit entry', async () => {
  try {
    await seed('admins/history@example.test', {});
    await seed('admins/other-history@example.test', {});
    await seed('students/seat-34', {name: 'Current student', seat: '34'});
    const admin = user('history');
    const other = user('other-history');
    const parent = user('history-parent');
    const dated = ['users', 'history', 'days', '2020-11-18'];
    const path = [...dated, 'attendance', 'seat-34'];
    const auditPath = id => [...dated, 'attendanceChanges', id];
    const details = {name: 'Current student', seat: '34'};
    const present = {status: 'present', leaveType: ''};
    const leave = {status: 'leave', leaveType: '事'};
    const entry = (before, after, extra) => ({...details, studentId: 'seat-34', before, after,
      actorUid: 'history', actorEmail: 'history@example.test', at: serverTimestamp(), ...extra});
    function correction(db, id, before, after, extra) {
      const batch = writeBatch(db);
      batch.set(doc(db, ...path), {...details, ...after, historyChangeId: id});
      batch.set(doc(db, ...auditPath(id)), entry(before, after, extra));
      return batch.commit();
    }
    await setDoc(doc(admin, ...dated), {students: {}});
    await denied(setDoc(doc(admin, ...path), {...details, ...present}));
    await denied(setDoc(doc(admin, ...path), {...details, ...present, historyChangeId: 'missing-audit'}));
    await denied(setDoc(doc(admin, ...auditPath('missing-record')), entry(null, present)));
    await denied(correction(admin, 'wrong-actor', null, present, {actorEmail: 'other-history@example.test'}));
    await correction(admin, 'backfill', null, present);
    await denied(correction(admin, 'wrong-before', null, leave));
    await denied(correction(admin, 'no-change', present, present));
    await denied(correction(admin, 'no-leave-type', present, {status:'leave', leaveType:''}));
    await seed('students/seat-34', {name: '', seat: '34'});
    await correction(admin, 'correction', present, leave);
    const audit = (await getDocFromServer(doc(admin, ...auditPath('correction')))).data();
    assert.deepEqual(audit.before, present);
    assert.deepEqual(audit.after, leave);
    assert.equal(audit.actorEmail, 'history@example.test');
    assert.ok(audit.at instanceof Timestamp);
    await denied(getDocFromServer(doc(parent, ...auditPath('correction'))));
    await denied(getDocFromServer(doc(other, ...auditPath('correction'))));
    await denied(updateDoc(doc(admin, ...auditPath('correction')), {actorUid: 'other-history'}));
    await denied(deleteDoc(doc(admin, ...auditPath('correction'))));

    await seed('students/seat-35', {name: 'Newly named', seat: '35'});
    const index = doc(admin, 'users', 'history', 'days', '2020-11-19');
    const firstMark = doc(index, 'attendance', 'seat-35');
    const auditRef = doc(index, 'attendanceChanges', 'first-mark');
    const batch = writeBatch(admin);
    batch.set(index, {students: {}});
    batch.set(firstMark, {name: 'Newly named', seat: '35', ...present, historyChangeId: auditRef.id});
    batch.set(auditRef, entry(null, present, {name: 'Newly named', seat: '35', studentId: 'seat-35'}));
    await batch.commit();
    assert.equal((await getDocFromServer(firstMark)).data().status, 'present');
  } finally {
    await Promise.all(apps.splice(0).map(deleteApp));
  }
});

test('award ledger is administered through central Google accounts', async () => {
  try {
    await seed('admins/award-admin@example.test', {});
    await seed('admins/award-other-admin@example.test', {});
    const admin = user('award-admin');
    const visitor = user('award-visitor');
    const other = user('award-other-admin');
    const room = ['classrooms', 'award-admin'];
    const roster = db => doc(db, ...room, 'settings', 'roster');
    const records = db => collection(db, ...room, 'adjustments');
    const growth = db => doc(db, ...room, 'settings', 'growth');
    const student = {name:'獎勵測試學生', seat:1};
    const active = {'seat-1':student};
    await denied(setDoc(roster(visitor), {active, archived:{}}));
    await setDoc(roster(admin), {active, archived:{}});
    await denied(getDocFromServer(roster(visitor)));
    await denied(getDocFromServer(roster(other)));
    await setDoc(growth(admin), {juvenile:10, adult:20, guardian:30, regress:false});
    await denied(getDocFromServer(growth(visitor)));
    const original = 'd888bbbb-2222-4333-8444-000099998888';
    const ref = doc(records(admin), original);
    const event = {version:2, delta:5, reason:'團隊合作', participants:active, createdAt:serverTimestamp()};
    await denied(setDoc(doc(records(visitor), original), event));
    await denied(setDoc(doc(records(other), original), event));
    await denied(setDoc(doc(records(admin), original), {...event, participants:{'seat-2':student}}));
    await setDoc(ref, event);
    await denied(updateDoc(ref, {delta:7}));
    await denied(deleteDoc(ref));
    await denied(getDocFromServer(doc(records(visitor), original)));
    await denied(setDoc(doc(admin, ...room, 'students', 'seat-1'), {...student, points:500}));
    const undo = doc(records(admin), 'undo-' + original);
    await denied(setDoc(undo, {...event, undoOf:original, delta:-10}));
    await setDoc(undo, {...event, undoOf:original, delta:-5});
    await denied(setDoc(undo, {...event, undoOf:original, delta:-5}));
  } finally {
    await Promise.all(apps.splice(0).map(deleteApp));
  }
});
