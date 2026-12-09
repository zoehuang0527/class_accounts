import { legacySeat, studentValue } from './student-links.js';

const submission = {
  submitted: '已繳交', missing: '未交', late: '遲交', absent: '缺席',
  pending: '待補', makeUp: '待補',
};
const attendance = {present: '出席', late: '遲到', leave: '請假', unknown: '未登記'};
const dateOf = item => item.examDate || item.dueDate || item.eventDate || '';

export async function personalDrafts(store, db, uid, feature, students) {
  const list = (...path) => store.getDocsFromServer(store.collection(db, ...path));
  const entries = async (...path) => (await list(...path)).docs.map(doc =>
    ({...doc.data(), sourceStudentId: doc.data().id, id: doc.id}));
  const lines = new Map(students.map(student => [student.id, []]));
  if (feature === 'award') {
    const balances = await entries('classrooms', uid, 'students');
    const byId = new Map(balances.map(item => [item.id, item]));
    for (const student of students) {
      const legacy = legacySeat(student);
      const candidates = legacy ? balances.filter(item => !item.archived && String(item.seat) === legacy &&
        item.name === student.name && !item.id.startsWith('student-') && !item.id.startsWith('seat-')) : [];
      const value = byId.get(student.id) || (candidates.length === 1 ? candidates[0] : undefined);
      if (Number.isInteger(value?.points)) lines.get(student.id).push('目前點數：' + value.points + ' 點');
    }
  } else if (feature === 'attendance') {
    const [days, roster] = await Promise.all([entries('users', uid, 'days'), entries('users', uid, 'students')]);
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
      entries('entries'), entries(feature + 'ContactProgress'), entries(feature + 'ManualItems'), entries(feature + 'Archives'),
    ]);
    const linkedById = new Map(linked.map(item => [item.id, item]));
    const archived = new Set(archives.map(item => item.source + '_' + item.id));
    const categories = feature === 'score' ? ['exam'] : ['homework', 'materials'];
    const source = [
      ...contact.filter(item => item.eventDate && categories.includes(item.category) &&
        !archived.has('contact_' + item.id)).map(item => ({...item, ...linkedById.get(item.id)})),
      ...manual.filter(item => !archived.has('manual_' + item.id)),
      ...archives,
    ].sort((a, b) => dateOf(b).localeCompare(dateOf(a)));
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
