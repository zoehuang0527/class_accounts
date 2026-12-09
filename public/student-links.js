export function bySeat(profiles) {
  return Object.fromEntries(profiles.filter(student => student.name)
    .map(student => [student.seat, student]));
}

// A legacy seat-based ID belongs permanently to that original pupil. A reused
// seat gets a new ID. Old numeric cells are never considered for a new ID.
export function legacySeat(student) {
  return student?.id?.startsWith('seat-') && !student.resetAt ? student.id.slice(5) : '';
}

export function studentValue(source, field, student) {
  const stable = source[field === 'scores' ? 'studentScores' : 'studentStatuses'] || {};
  if (Object.hasOwn(stable, student.id)) return stable[student.id];
  const seat = legacySeat(student);
  return seat ? source[field]?.[seat] : undefined;
}

export function projectGrades(data, roster) {
  const project = field => Object.fromEntries(Object.entries(roster).flatMap(([seat, student]) => {
    const value = studentValue(data, field, student);
    return value === undefined ? [] : [[seat, value]];
  }));
  return {...data, scores: project('scores'), statuses: project('statuses')};
}

export function stableFields(item) {
  return {studentScores: item.studentScores || {}, studentStatuses: item.studentStatuses || {}};
}

export function archiveFields(item) {
  return {...stableFields(item), scores: item.scores || {}, statuses: item.statuses || {}};
}

export async function readSeat(transaction, doc, db, seat) {
  const slot = (await transaction.get(doc(db, 'rosterSlots', seat))).data();
  if (slot) return slot.studentId;
  const legacy = (await transaction.get(doc(db, 'students', 'seat-' + seat))).data();
  return legacy?.name ? 'seat-' + seat : '';
}

export async function stableGradeChanges(transaction, doc, db, roster, changes) {
  const result = {};
  for (const [field, values] of Object.entries(changes)) {
    const target = field === 'scores' ? 'studentScores' : 'studentStatuses';
    const cells = await Promise.all(Object.entries(values).map(async ([seat, value]) => {
      const student = roster[seat];
      if (!student) return null;
      if (await readSeat(transaction, doc, db, seat) !== student.id) {
        throw new Error('名冊座號已變更，請重新選取學生。');
      }
      return [student.id, value];
    }));
    const filtered = cells.filter(Boolean);
    if (filtered.length) result[target] = Object.fromEntries(filtered);
  }
  return result;
}

export function reconcileChart(chart, profiles, columns) {
  const students = Object.fromEntries(profiles.map(profile => [profile.id, {name: profile.name, number: Number(profile.seat)}]));
  const legacy = new Map(profiles.filter(profile => legacySeat(profile))
    .map(profile => [legacySeat(profile) + ':' + profile.name, profile.id]));
  const seen = new Set();
  const seats = Array.from({length: columns * 6}, (_, index) => {
    const old = chart.seats[index];
    const previous = chart.students[old];
    const student = Object.hasOwn(students, old) ? old : previous && legacy.get(previous.number + ':' + previous.name);
    if (!student || seen.has(student)) return null;
    seen.add(student);
    return student;
  });
  return {students, seats};
}
