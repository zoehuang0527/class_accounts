import { dateInTerm, legacyTerm, termPath } from './school-terms.js';
import { legacySeat, studentValue } from './student-links.js';

const submission = {
  submitted: '已繳交', missing: '未交', late: '遲交', absent: '缺席',
  pending: '待補', makeUp: '待補',
};
const attendance = {present: '出席', late: '遲到', leave: '請假', unknown: '未登記'};
const dateOf = item => item.examDate || item.dueDate || item.eventDate || '';

export async function platformEntries(store, db, ...path) {
  return (await store.getDocsFromServer(store.collection(db, ...path))).docs.map(doc => {
    const data = doc.data();
    return {...data, sourceStudentId: data.id, id: doc.id};
  });
}

export function gradeItems(feature, contact, linked, manual, archives) {
  const linkedById = new Map(linked.map(item => [item.id, item]));
  const archived = new Set(archives.map(item => item.source + '_' + (item.sourceStudentId || item.id)));
  const restored = new Set([...manual.map(item => item.id), ...archives.filter(item => item.source === 'manual')
    .map(item => item.sourceStudentId || item.id)].filter(id => id.startsWith('restored_contact_')).map(id => id.slice(9)));
  const categories = feature === 'score' ? ['exam'] : ['homework', 'materials'];
  return [
    ...contact.filter(item => item.eventDate && categories.includes(item.category) &&
      !archived.has('contact_' + item.id) && !restored.has('contact_' + item.id))
      .map(item => ({...item, ...linkedById.get(item.id)})),
    ...manual.filter(item => !archived.has('manual_' + item.id)),
    ...archives,
  ].sort((a, b) => dateOf(b).localeCompare(dateOf(a)));
}

export async function personalDrafts(store, db, uid, feature, students, term) {
  const entries = (...path) => platformEntries(store, db, ...termPath(term?.id, ...path));
  const lines = new Map(students.map(student => [student.id, []]));
  if (feature === 'award') {
    const { classroomSnapshot, rosterFromStudents } = await import('./platforms/award/classroom.js');
    const path = ['classrooms', uid];
    const [balances, journal, roster] = await Promise.all([
      entries(...path, 'students'),
      store.getDocsFromServer(store.query(store.collection(db, ...termPath(term?.id, ...path, 'adjustments')), store.orderBy('createdAt', 'desc'))),
      store.getDocFromServer(store.doc(db, ...termPath(term?.id, ...path, 'settings', 'roster'))),
    ]);
    const baseById = new Map(balances.map(item => [item.id, item.points]));
    // Old deployments could save an award under an independent ID. Only match
    // an unambiguous original seat and name, never a successor in a reused seat.
    for (const student of students) {
      if (baseById.has(student.id)) continue;
      const seat = legacySeat(student);
      const candidates = seat ? balances.filter(item => !item.archived && String(item.seat) === seat &&
        item.name === student.name && !item.id.startsWith('student-') && !item.id.startsWith('seat-')) : [];
      if (candidates.length === 1) baseById.set(student.id, candidates[0].points);
    }
    const records = journal.docs.map(doc => {
      const entry = doc.data();
      return {...entry, id:doc.id, createdAt:entry.createdAt.toMillis()};
    });
    const current = roster.data() ?? rosterFromStudents(students.filter(student => baseById.has(student.id)));
    const snapshot = classroomSnapshot(current, baseById, records, {regress:true});
    for (const student of snapshot.students) {
      if (lines.has(student.id)) lines.get(student.id).push('目前點數：' + student.points + ' 點');
    }
  } else if (feature === 'attendance') {
    const [days, roster] = await Promise.all([
      entries('users', uid, 'days'),
      !term || term.id === legacyTerm ? entries('users', uid, 'students') : [],
    ]);
    const former = new Map(roster.map(item => [String(item.seat), item]));
    const daily = await Promise.all(days.map(async ({id}) => [id,
      new Map((await entries('users', uid, 'days', id, 'attendance')).map(item => [item.id, item]))]));
    daily.sort(([a], [b]) => b.localeCompare(a));
    for (const student of students) {
      const participant = former.get(legacySeat(student));
      for (const [date, records] of daily) {
        const old = participant?.name === student.name ? records.get(participant.sourceStudentId) : undefined;
        const value = records.get(student.id) || (old?.name === student.name ? old : undefined);
        if (attendance[value?.status]) lines.get(student.id).push(date + ' · ' + attendance[value.status]);
      }
    }
  } else {
    const [contact, linked, manual, archives] = await Promise.all([
      platformEntries(store, db, 'entries'), entries(feature + 'ContactProgress'), entries(feature + 'ManualItems'), entries(feature + 'Archives'),
    ]);
    const source = gradeItems(feature, contact.filter(item => dateInTerm(item.eventDate, term)), linked, manual, archives);
    for (const item of source) {
      for (const student of students) {
        const score = studentValue(item, 'scores', student);
        const status = submission[studentValue(item, 'statuses', student)];
        const result = [Number.isInteger(score) ? (score / 100) + ' 分' : '', status || ''].filter(Boolean);
        if (result.length) lines.get(student.id).push([dateOf(item), item.title, result.join(' · ')].filter(Boolean).join(' · '));
      }
    }
  }
  return Object.fromEntries([...lines].map(([id, values]) => [id, boundedText(values)]));
}

function boundedText(lines) {
  const result = [];
  let length = 0;
  for (const line of lines) {
    if (length + line.length + 1 > 6000) break;
    result.push(line);
    length += line.length + 1;
  }
  return result.join('\n');
}
