import assert from 'node:assert/strict';
import test from 'node:test';
import { bySeat, projectGrades, reconcileChart, stableGradeChanges, studentValue } from '../public/student-links.js';
import { gradeItems } from '../public/platform-records.js';
import { draftComments, semesterPeriod, summarizeStudent, summarySections } from '../public/semester-summary.js';

const formerSeat = {id: 'seat-1', seat: '2', name: 'Previous student'};
const replacement = {id: 'student-abcdefghijklmnopqrst', seat: '1', name: 'New student'};

test('semester summaries separate unrecorded work, count zero scores and follow stable student IDs', () => {
  const stamp = day => ({toMillis: () => Date.parse(day + 'T02:00:00Z')});
  const period = semesterPeriod('第一學期', '2026-09-01', '2027-01-31', '2026-12-15');
  assert.equal(period.through, '2026-12-15');
  assert.throws(() => semesterPeriod('第一學期', '2026-09-31', '2027-01-31', '2026-12-15'), /有效/);
  const archived = gradeItems('homework', [{id:'reading', eventDate:'2026-12-01', category:'homework'}], [], [], [{
    id:'contact_reading', sourceStudentId:'reading', source:'contact', dueDate:'2026-12-01', statuses:{1:'late'},
  }]);
  assert.equal(archived.length, 1);
  assert.equal(gradeItems('homework', [{id:'reading', eventDate:'2026-12-01', category:'homework'}], [], [], [{
    id:'manual_restored_contact_reading', sourceStudentId:'restored_contact_reading', source:'manual', dueDate:'2026-12-01',
  }]).length, 1);
  const sources = {
    attendance: [{date:'2026-12-01', roster:{[formerSeat.id]:{}}, records:new Map()},
      {date:'2026-12-09', records:new Map([[formerSeat.id, {status:'leave', leaveType:'病'}]])}],
    legacyAttendance:new Map(),
    homework: [...archived, {dueDate:'2026-12-12'}, {dueDate:'2027-01-01', statuses:{1:'missing'}}],
    score: [{examDate:'2026-12-01', subject:'math', scores:{1:0}},
      {examDate:'2026-12-10', subject:'math', scores:{1:9000}, statuses:{1:'absent'}}],
    award: [{id:'undo', undoOf:'original', delta:-3, createdAt:stamp('2026-12-15'), participants:{[formerSeat.id]:{}}},
      {id:'original', delta:3, reason:'已撤銷的事由', createdAt:stamp('2026-12-10'), participants:{[formerSeat.id]:{}}},
      {id:'new', delta:1, reason:'協助小組整理', createdAt:stamp('2026-12-09'), participants:{[formerSeat.id]:{}}}],
  };
  const statistics = summarizeStudent(formerSeat, period, sources);
  assert.deepEqual(statistics.homework, {submitted:0, late:1, pending:0, missing:0, unknown:1});
  assert.equal(statistics.attendance.unknown, 1);
  assert.equal(statistics.attendance.leave, 1);
  assert.match(summarySections(statistics).score, /平均 0 分/);
  assert.match(summarySections(statistics).score, /缺考 1 項/);
  assert.equal(statistics.points, 1);
  assert.match(draftComments(statistics).dailyComment, /協助小組整理/);
  assert.doesNotMatch(draftComments(statistics).dailyComment, /病|已撤銷的事由/);
  const successor = summarizeStudent({...replacement, createdAt:stamp('2026-12-08')}, period, sources);
  assert.equal(successor.homework.late, 0);
  assert.equal(successor.points, 0);
  assert.equal(successor.scores.size, 0);
  assert.equal(statistics.trends.length, 0);
  const comparable = Array.from({length:4}, (_, index) => ({examDate:'2026-12-0' + (index + 1), subject:'math',
    examType:'quiz', scores:{1:1000 * (index + 5)}}));
  const withTrend = summarizeStudent(formerSeat, period, {...sources, score:comparable});
  assert.deepEqual(withTrend.trends, [{label:'數學小考', earlier:55, later:75}]);
  assert.match(draftComments(withTrend).learningComment, /平均分數提高了 20 分/);
});

test('former numeric cells follow their original pupil after a move', () => {
  const data = {scores: {'1': 8500}, statuses: {'1': 'late'}};
  const projected = projectGrades(data, bySeat([formerSeat, replacement]));
  assert.deepEqual(projected.scores, {'2': 8500});
  assert.deepEqual(projected.statuses, {'2': 'late'});
  assert.equal(studentValue(data, 'scores', replacement), undefined);
  assert.equal(studentValue({...data, studentScores: {[formerSeat.id]: null}}, 'scores', formerSeat), null);
  assert.equal(studentValue(data, 'scores', {...formerSeat, resetAt: Date.now()}), undefined);
});

test('a stale seat selection cannot update the replacement pupil', async () => {
  const roster = bySeat([{...formerSeat, seat: '1'}]);
  const transaction = {get: async ref => ({data: () => ref.includes('rosterSlots') ? {studentId: replacement.id} : null})};
  const doc = (_db, ...path) => path.join('/');
  await assert.rejects(stableGradeChanges(transaction, doc, {}, roster, {scores: {'1': 9900}}), /名冊座號已變更/);
  const changes = await stableGradeChanges(transaction, doc, {}, bySeat([replacement]), {statuses: {'1': 'submitted', '5': 'late'}});
  assert.deepEqual(changes, {studentStatuses: {[replacement.id]: 'submitted'}});
});

test('physical seating positions follow the stable pupil and replacements start unassigned', () => {
  const chart = {students: {'seat-1': {name: formerSeat.name, number: 1}}, seats: ['seat-1']};
  const moved = reconcileChart(chart, [formerSeat, replacement], 6);
  assert.equal(moved.seats[0], formerSeat.id);
  assert.equal(moved.students[formerSeat.id].number, 2);
  assert.ok(!moved.seats.includes(replacement.id));
  assert.equal(reconcileChart(chart, [replacement], 6).seats[0], null);
});
