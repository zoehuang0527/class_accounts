import { blankCalendar, nextSchoolTerm } from './school-terms.js';

export function schoolTermStorage(store, db, watchDocument) {
  const calendarRef = store.doc(db, 'settings', 'termCalendar');
  const snapshotRef = id => store.doc(db, 'schoolTermRosters', id);
  const read = async ref => (await store.getDocFromServer(ref)).data();

  return {
    read: async () => await read(calendarRef) || blankCalendar,
    watch: (callback, error) => watchDocument(calendarRef, data => callback(data || blankCalendar), error),
    roster: async id => (await read(snapshotRef(id)))?.students || [],
    open: (values, expectedActive) => store.runTransaction(db, async transaction => {
      const calendar = (await transaction.get(calendarRef)).data() || blankCalendar;
      if (calendar.active !== expectedActive) throw new Error('目前學期已變更，請重新確認後再試。');
      const term = nextSchoolTerm(values, calendar);
      const seats = Array.from({length: 36}, (_, index) => String(index + 1));
      const pointers = await Promise.all(seats.map(seat => transaction.get(store.doc(db, 'rosterSlots', seat))));
      const ids = seats.map((seat, index) => pointers[index].exists() ? pointers[index].data().studentId : 'seat-' + seat);
      const profiles = await Promise.all(ids.filter(Boolean).map(id => transaction.get(store.doc(db, 'students', id))));
      const students = profiles.filter(profile => profile.data()?.name).map(profile => ({...profile.data(), id:profile.id}));
      transaction.set(snapshotRef(calendar.active), {students});
      transaction.set(snapshotRef(term.id), {students});
      transaction.set(calendarRef, {active:term.id, terms:[...calendar.terms, term]});
      return term;
    }),
  };
}
