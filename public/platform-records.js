const submission = {
  submitted: '已繳交', missing: '未交', late: '遲交', absent: '缺席',
  pending: '待補', makeUp: '待補',
};
const attendance = {present: '出席', late: '遲到', leave: '請假', unknown: '未登記'};

export async function personalDraft(store, db, uid, feature, student) {
  const list = (...path) => store.getDocsFromServer(store.collection(db, ...path));
  const entries = async (...path) => (await list(...path)).docs.map(doc => ({id: doc.id, ...doc.data()}));
  const lines = [];
  if (feature === 'award') {
    const students = await entries('classrooms', uid, 'students');
    const matches = students.filter(item => !item.archived && String(item.seat) === student.seat && item.name === student.name);
    if (matches.length === 1) lines.push('目前點數：' + matches[0].points + ' 點');
  } else if (feature === 'attendance') {
    const roster = await store.getDocFromServer(store.doc(db, 'users', uid, 'students', student.seat));
    const participant = roster.data();
    if (participant?.name === student.name) {
      const days = await entries('users', uid, 'days');
      const results = await Promise.all(days.map(async ({id}) => {
        const snap = await store.getDocFromServer(store.doc(db, 'users', uid, 'days', id, 'attendance', participant.id));
        const value = snap.data();
        return value && attendance[value.status] ? id + ' · ' + attendance[value.status] : '';
      }));
      lines.push(...results.filter(Boolean).sort().reverse());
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
      const score = item.scores?.[student.seat];
      const status = submission[item.statuses?.[student.seat]];
      const result = [Number.isInteger(score) ? (score / 100) + ' 分' : '', status || ''].filter(Boolean);
      if (result.length) lines.push([dateOf(item), item.title, result.join(' · ')].filter(Boolean).join(' · '));
    }
  }
  return boundedText(lines);
}

const dateOf = item => item.examDate || item.dueDate || item.eventDate || '';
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
