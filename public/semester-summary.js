import { blankCalendar, dateInTerm, legacyTerm, termContext, termPath } from './school-terms.js';
import { dateInTaipei } from './homepage.js';
import { gradeItems, platformEntries } from './platform-records.js';
import { legacySeat, studentValue } from './student-links.js';

export const sectionLabels = {
  attendance: '出缺席', award: '班級獎勵', homework: '作業繳交', score: '學習成績',
  dailyComment: '日常評語', learningComment: '學習評語',
};
export const sectionPermissions = {
  attendance: ['attendance'], award: ['award'], homework: ['homework'], score: ['score'],
  dailyComment: ['attendance', 'award'], learningComment: ['homework', 'score'],
};
export const commentKeys = ['dailyComment', 'learningComment'];
const subjects = {chinese: '國語', english: '英語', math: '數學', history: '歷史', geography: '地理',
  civics: '公民', science: '自然', other: '其他或未分類'};
const assessmentTypes = {quiz: '小考', major: '大考', term: '段考'};
const dateOf = item => item.examDate || item.dueDate || item.eventDate || '';
const storedDate = value => value?.toMillis ? dateInTaipei(value.toMillis()) : '';

export function semesterPeriod(label, start, end, today = dateInTaipei()) {
  const date = /^\d{4}-\d{2}-\d{2}$/;
  const validDate = value => date.test(value) && !Number.isNaN(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
  if (!label.trim() || label.trim().length > 60 || !validDate(start) || !validDate(end) || start > end || start > today) {
    throw new Error('請輸入學期名稱與有效的起訖日期。');
  }
  return {id: start + '_' + end, label: label.trim(), start, end, through: end < today ? end : today};
}

function counts(keys) {
  return Object.fromEntries(keys.map(key => [key, 0]));
}

export function summarizeStudent(student, period, sources) {
  const enrollment = storedDate(student.createdAt);
  const inTerm = date => Boolean(date && date >= period.start && date >= enrollment && date <= period.through);
  const attendance = counts(['present', 'late', 'leave', 'absent', 'unknown']);
  for (const {date, records, roster} of sources.attendance) {
    if (!inTerm(date)) continue;
    const dayStudent = roster?.[student.id];
    const former = sources.legacyAttendance.get(legacySeat(student));
    const old = former?.name === student.name ? records.get(former.sourceStudentId) : undefined;
    const record = records.get(student.id) || (old?.name === student.name ? old : undefined);
    if (record && Object.hasOwn(attendance, record.status)) attendance[record.status]++;
    else if (record || dayStudent) attendance.unknown++;
  }
  const homework = counts(['submitted', 'late', 'pending', 'missing', 'unknown']);
  for (const item of sources.homework) {
    if (!inTerm(dateOf(item))) continue;
    const status = studentValue(item, 'statuses', student);
    homework[Object.hasOwn(homework, status) ? status : 'unknown']++;
  }
  const scores = new Map();
  const comparisons = new Map();
  let assessments = 0;
  let absent = 0;
  for (const item of sources.score) {
    if (!inTerm(dateOf(item))) continue;
    assessments++;
    if (studentValue(item, 'statuses', student) === 'absent') { absent++; continue; }
    const score = studentValue(item, 'scores', student);
    if (!Number.isInteger(score) || score < 0 || score > 10000) continue;
    const label = subjects[item.subject] || subjects.other;
    if (!scores.has(label)) scores.set(label, []);
    scores.get(label).push(score);
    const type = assessmentTypes[item.examType];
    if (type && item.subject && item.subject !== 'other' && Object.hasOwn(subjects, item.subject)) {
      const key = `${label}${type}`;
      if (!comparisons.has(key)) comparisons.set(key, []);
      comparisons.get(key).push({date:dateOf(item), score});
    }
  }
  let points = 0;
  let adjustments = 0;
  const reasons = [];
  const reversals = new Set(sources.award.filter(item => item.undoOf && storedDate(item.createdAt) &&
    storedDate(item.createdAt) <= period.through).map(item => item.undoOf));
  for (const item of sources.award) {
    if (!inTerm(storedDate(item.createdAt)) || !Number.isInteger(item.delta)) continue;
    if (!Object.hasOwn(item.participants || {}, student.id) &&
      !(Array.isArray(item.students) && item.students.some(entry => entry?.id === student.id))) continue;
    adjustments++;
    points += item.delta;
    if (item.delta > 0 && !item.undoOf && !reversals.has(item.id) && item.reason && reasons.length < 3) {
      reasons.push(item.reason.slice(0, 120));
    }
  }
  const trends = [...comparisons].flatMap(([label, values]) => {
    const dates = [...new Set(values.map(item => item.date))].sort();
    if (dates.length < 4) return [];
    const cutoff = dates[Math.floor(dates.length / 2)];
    const earlier = values.filter(item => item.date < cutoff).map(item => item.score);
    const later = values.filter(item => item.date >= cutoff).map(item => item.score);
    return [{label, earlier:average(earlier), later:average(later)}];
  });
  return {attendance, homework, scores, assessments, absent, points, adjustments, reasons, trends};
}

const total = data => Object.values(data).reduce((sum, value) => sum + value, 0);
const average = values => values.reduce((sum, value) => sum + value, 0) / values.length / 100;
const scoreText = value => new Intl.NumberFormat('zh-TW', {maximumFractionDigits: 2}).format(value);

export function summarySections(data) {
  const {attendance:a, homework:h, assessments, absent, scores, points, reasons, adjustments, trends} = data;
  const scored = [...scores.values()].reduce((sum, values) => sum + values.length, 0);
  return {
    attendance: total(a) ? `已有登記 ${total(a) - a.unknown} 天\n出席 ${a.present} 天、遲到 ${a.late} 天、請假 ${a.leave} 天` +
      (a.absent ? `、有明確缺席紀錄 ${a.absent} 天` : '') + `\n日名冊內尚未登記 ${a.unknown} 天` : '本期沒有可統計的點名紀錄。',
    award: adjustments ? [`本期點數淨異動 ${points} 點（共 ${adjustments} 筆調整，含撤銷）`,
      ...reasons.map(reason => '獎勵事由 · ' + reason)].join('\n') : '本期沒有點數異動紀錄。',
    homework: total(h) ? `已到期 ${total(h)} 項\n已繳 ${h.submitted} 項、遲交 ${h.late} 項、待補 ${h.pending} 項、未繳 ${h.missing} 項\n尚未登記 ${h.unknown} 項` : '本期沒有已到期的繳交事項。',
    score: assessments ? [`已評分 ${scored} 項、缺考 ${absent} 項、尚無分數 ${assessments - scored - absent} 項`,
      ...[...scores].map(([subject, values]) => `${subject} · ${values.length} 項，已評分平均 ${scoreText(average(values))} 分（等權平均）`),
      ...trends.map(({label, earlier, later}) => `${label} · 依評量日期分組，較早平均 ${scoreText(earlier)} 分，較晚平均 ${scoreText(later)} 分`),
    ].join('\n') : '本期沒有可統計的評量項目。',
  };
}

export function draftComments(data) {
  const {attendance:a, homework:h, scores, reasons, trends} = data;
  const known = total(a) - a.unknown;
  const scored = [...scores.values()].reduce((sum, values) => sum + values.length, 0);
  const pending = h.pending + h.missing;
  const improvement = trends.find(({earlier, later}) => later - earlier >= 5);
  return {
    dailyComment: [known ? `本期已有 ${known} 天完成出勤登記，其中 ${a.present} 天準時出席。` : '',
      reasons.length ? `本期曾因「${reasons[0]}」獲得肯定。` : '',
      '接下來可以選一項想持續練習的日常習慣，定期回顧自己的表現。'].join(''),
    learningComment: [h.submitted + h.late ? `本期已完成繳交 ${h.submitted + h.late} 項。` : '',
      pending ? `目前有 ${pending} 項紀錄為未繳或待補，建議確認補交順序並逐項完成。` : '',
      improvement ? `${improvement.label}較近期的平均分數提高了 ${scoreText(improvement.later - improvement.earlier)} 分。` : '',
      scored ? `本期有 ${scored} 項已評分的評量，可以利用訂正紀錄整理需要再練習的內容。` : '',
      !scored && !pending && !h.submitted && !h.late ? '可以從一項想加強的學習目標開始，定期回顧練習成果。' : ''].join(''),
  };
}

export async function readSemesterSources(store, db, uid, period, calendar = blankCalendar) {
  const contact = await platformEntries(store, db, 'entries');
  const scopes = [termContext(calendar, legacyTerm), ...calendar.terms].filter(term =>
    (!term.start || term.start <= period.through) && (!term.end || term.end >= period.start) &&
    (!term.before || term.before > period.start));
  const sets = await Promise.all(scopes.map(async term => {
    const read = (...path) => platformEntries(store, db, ...termPath(term.id, ...path));
    const user = ['users', uid];
    const grade = async feature => gradeItems(feature, contact.filter(item => dateInTerm(item.eventDate, term)),
      ...await Promise.all([read(feature + 'ContactProgress'), read(feature + 'ManualItems'), read(feature + 'Archives')]));
    const [days, legacy, award, homework, score] = await Promise.all([
      read(...user, 'days'), term.id === legacyTerm ? read(...user, 'students') : [],
      read('classrooms', uid, 'adjustments'), grade('homework'), grade('score'),
    ]);
    const relevant = days.filter(day => day.id >= period.start && day.id <= period.through && dateInTerm(day.id, term));
    const attendance = [];
    for (let offset = 0; offset < relevant.length; offset += 12) {
      const part = await Promise.all(relevant.slice(offset, offset + 12).map(async day => ({date: day.id, roster: day.students,
        records: new Map((await read(...user, 'days', day.id, 'attendance')).map(item => [item.id, item]))})));
      attendance.push(...part);
    }
    // Reward reversals must remain linked to the original event within their own ledger.
    const scopeId = term.id + '/';
    return {attendance, legacy, award: award.map(item => ({...item, id:scopeId + item.id,
      ...(item.undoOf ? {undoOf:scopeId + item.undoOf} : {})})), homework, score};
  }));
  const combined = name => sets.flatMap(set => set[name]);
  const award = combined('award').sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0));
  return {attendance:combined('attendance'), legacyAttendance:new Map(combined('legacy').map(item => [String(item.seat), item])),
    award, homework:combined('homework'), score:combined('score')};
}
