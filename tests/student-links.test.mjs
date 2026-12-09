import assert from 'node:assert/strict';
import test from 'node:test';
import { bySeat, projectGrades, reconcileChart, stableGradeChanges, studentValue } from '../public/student-links.js';

const formerSeat = {id: 'seat-1', seat: '2', name: 'Previous student'};
const replacement = {id: 'student-abcdefghijklmnopqrst', seat: '1', name: 'New student'};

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
