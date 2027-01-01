import { schoolTermStorage } from './school-term-storage.js';
import { blankCalendar, termPath } from './school-terms.js';
import { semesterStorage } from './semester-storage.js';

export async function connect() {
  const response = await fetch('/__/firebase/init.json');
  if (!response.ok) throw new Error('Firebase config unavailable');
  const config = await response.json();
  const sdk = 'https://www.gstatic.com/firebasejs/12.6.0/';
  const [app, authApi, store] = await Promise.all([
    import(sdk + 'firebase-app.js'),
    import(sdk + 'firebase-auth.js'),
    import(sdk + 'firebase-firestore.js'),
  ]);
  const firebase = app.initializeApp(config);
  const auth = authApi.getAuth(firebase);
  const db = store.getFirestore(firebase);
  const document = (collection, id) => store.doc(db, collection, id);
  const permissions = document('settings', 'permissions');
  const list = name => store.collection(db, name);
  const actor = () => auth.currentUser.email;
  const stamp = () => store.serverTimestamp();
  const roster = id => document('students', id);
  const slot = seat => document('rosterSlots', seat);
  const board = document('classRoleBoards', 'current');
  const sharedChart = document('classShared', 'chart');
  const record = (id, feature, term) => store.doc(db, ...termPath(term, 'students', id, 'records', feature));
  const schoolTerms = schoolTermStorage(store, db, watchDocument);
  const emptyQuota = {student: '', parent1: '', parent2: ''};

  async function occupant(transaction, seat) {
    const pointer = (await transaction.get(slot(seat))).data();
    if (pointer) return pointer.studentId;
    const legacy = (await transaction.get(roster('seat-' + seat))).data();
    return legacy?.name ? 'seat-' + seat : '';
  }

  function changedSlot(studentId, claimAfter = stamp()) {
    return {studentId, changedAt: stamp(), claimAfter};
  }

  function review(uid, fields) {
    const application = document('applications', uid);
    return store.runTransaction(db, async transaction => {
      const current = (await transaction.get(application)).data();
      const previousId = current.status === 'approved' ? current.studentId : '';
      const nextId = fields.status === 'approved' ? fields.studentId : '';
      const quotas = new Map();
      for (const id of new Set([previousId, nextId].filter(Boolean))) {
        const ref = document('studentAccounts', id);
        const snapshot = await transaction.get(ref);
        quotas.set(id, {ref, data: snapshot.data() || {...emptyQuota}});
      }
      if (previousId && previousId !== nextId) {
        const data = quotas.get(previousId).data;
        for (const slot of Object.keys(data)) {
          if (data[slot] === uid) data[slot] = '';
        }
      }
      if (nextId) {
        const data = quotas.get(nextId).data;
        const slots = current.role === 'student' ? ['student'] : ['parent1', 'parent2'];
        const seat = slots.find(slot => data[slot] === uid) || slots.find(slot => data[slot] === '');
        if (!seat) throw new Error('student-account-limit');
        data[seat] = uid;
      }
      for (const {ref, data} of quotas.values()) transaction.set(ref, data);
      const event = store.doc(list('reviewEvents'));
      transaction.set(event, {
        uid, name: current.name, before: current.status, after: fields.status,
        previousStudent: current.studentId || '', studentId: fields.studentId || current.studentId || '',
        actor: actor(), at: stamp(),
      });
      transaction.update(application, {...fields, reviewEvent: event.id});
    });
  }

  function apply(uid, fields, repeat) {
    const ref = document('applications', uid);
    if (!repeat) return store.setDoc(ref, {...fields, createdAt: stamp()});
    const version = store.doc(store.collection(ref, 'previous'));
    return store.runTransaction(db, async transaction => {
      const previous = (await transaction.get(ref)).data();
      transaction.set(version, previous);
      transaction.set(ref, {...fields, createdAt: stamp(), previousApplication: version.id});
    });
  }

  function nameStudent(seat, name, expectedId, expected) {
    return store.runTransaction(db, async transaction => {
      const id = await occupant(transaction, seat);
      if (id !== expectedId) throw new Error('seat-changed');
      if (!id) {
        const pointer = (await transaction.get(slot(seat))).data();
        const previousSeat = pointer ? null : (await transaction.get(roster('seat-' + seat))).data();
        const ref = roster('student-' + store.doc(list('students')).id);
        transaction.set(ref, {name, seat, createdAt: stamp()});
        transaction.set(slot(seat), changedSlot(ref.id, pointer?.claimAfter || previousSeat?.resetAt || store.Timestamp.fromMillis(0)));
        return;
      }
      const ref = roster(id);
      const current = (await transaction.get(ref)).data();
      if (current.name !== expected.name || current.seat !== seat) {
        throw new Error('seat-changed');
      }
      if (current.name === name) return;
      const event = store.doc(list('rosterEvents'));
      transaction.set(event, {studentId: id, before: current.name, after: name, actor: actor(), at: stamp()});
      transaction.update(ref, {name, nameEvent: event.id});
    });
  }

  function moveStudent(id, from, to, expectedOther) {
    return store.runTransaction(db, async transaction => {
      const [source, other, roles, chart] = await Promise.all([
        occupant(transaction, from), occupant(transaction, to), transaction.get(board), transaction.get(sharedChart),
      ]);
      if (source !== id || other !== expectedOther) throw new Error('seat-changed');
      const moves = [[id, from, to], ...(other ? [[other, to, from]] : [])];
      for (const [studentId, before, after] of moves) {
        const event = store.doc(list('rosterEvents'));
        transaction.set(event, {kind: 'move', studentId, before, after, actor: actor(), at: stamp()});
        transaction.update(roster(studentId), {seat: after, moveEvent: event.id});
      }
      transaction.set(slot(from), changedSlot(other));
      transaction.set(slot(to), changedSlot(id));
      if (roles.exists()) {
        const bySeat = new Map(moves.map(([studentId, before]) => [before, studentId]));
        const newSeats = new Map(moves.map(([studentId,, after]) => [studentId, after]));
        const {assignments, assignees = {}} = roles.data();
        for (const [role, seat] of Object.entries(assignments)) {
          const studentId = assignees[role] || bySeat.get(seat);
          if (newSeats.has(studentId)) {
            assignees[role] = studentId;
            assignments[role] = newSeats.get(studentId);
          }
        }
        transaction.update(board, {assignments, assignees});
      }
      if (chart.exists()) transaction.update(sharedChart, {seats: chart.data().seats.map(seat =>
        seat === Number(from) ? Number(to) : seat === Number(to) && other ? Number(from) : seat)});
    });
  }

  async function archiveStudent(id, expected, features) {
    const { listRoles } = await import('./roles/board.js');
    const related = await Promise.all([['seat', expected.seat], ['studentId', id]].map(([field, value]) =>
      store.getDocsFromServer(store.query(list('applications'), store.where(field, '==', value)))));
    return store.runTransaction(db, async transaction => {
      const ref = roster(id);
      const student = (await transaction.get(ref)).data();
      if (!student.name || student.name !== expected.name || (student.archiveId || '') !== (expected.archiveId || '')) {
        throw new Error('seat-changed');
      }
      const quota = document('studentAccounts', id);
      const calendar = (await transaction.get(document('settings', 'termCalendar'))).data() || blankCalendar;
      const active = calendar.active;
      const [slots, roleBoard, chart, ...records] = await Promise.all([quota, board, sharedChart,
        ...features.map(feature => record(id, feature, active))].map(ref => transaction.get(ref)));
      const bound = new Set(Object.values(slots.data() || {}).filter(Boolean));
      const ids = new Set([...bound, ...related.flatMap(snapshot => snapshot.docs.map(item => item.id))]);
      const applications = await Promise.all([...ids].map(uid => transaction.get(document('applications', uid))));
      if (applications.some(item => bound.has(item.id) &&
        (item.data()?.status !== 'approved' || item.data().studentId !== id))) {
        throw new Error('seat-changed');
      }
      const former = applications.filter(item => {
        if (bound.has(item.id)) return true;
        const data = item.data();
        return data && (!student.resetAt || data.createdAt?.toMillis() > student.resetAt.toMillis()) &&
          (data.studentId ? data.studentId === id : data.seat === student.seat);
      });
      const assignmentMap = roleBoard.data()?.assignments || {};
      const assignees = roleBoard.data()?.assignees || {};
      const belongedToStudent = ([key, seat]) => assignees[key] ? assignees[key] === id : seat === student.seat;
      const labels = Object.fromEntries(roleBoard.exists() ? listRoles(roleBoard.data()).map(role => [role.id, role.name]) : []);
      const assignments = Object.fromEntries(Object.entries(assignmentMap).filter(belongedToStudent)
        .map(([key]) => [key, labels[key] || key]));
      const archive = store.doc(list('studentArchives'));
      transaction.set(archive, {
        studentId: id, seat: student.seat, name: student.name,
        records: Object.fromEntries(records.filter(item => item.exists()).map(item => [item.id, item.data()])),
        applications: Object.fromEntries(former.map(item => [item.id, item.data()])),
        assignments, actor: actor(), at: stamp(),
      });
      for (const item of records) if (item.exists()) transaction.delete(item.ref);
      for (const item of applications) {
        if (bound.has(item.id)) transaction.update(item.ref, {status: 'archived', archiveId: archive.id});
      }
      if (slots.exists()) transaction.set(quota, emptyQuota);
      if (Object.keys(assignments).length) transaction.update(board, {
          assignments: Object.fromEntries(Object.entries(assignmentMap).filter(entry => !belongedToStudent(entry))),
          assignees: Object.fromEntries(Object.entries(assignees).filter(([, studentId]) => studentId !== id)),
      });
      transaction.update(ref, {name: '', archiveId: archive.id, resetAt: stamp()});
      transaction.set(slot(student.seat), changedSlot(''));
      if (chart.exists()) transaction.update(sharedChart, {seats: chart.data().seats.map(seat =>
        seat === Number(student.seat) ? null : seat)});
    });
  }

  function changeRecord(id, feature, expectedArchive, text, published, term) {
    return store.runTransaction(db, async transaction => {
      const student = (await transaction.get(roster(id))).data();
      if (!student.name || (student.archiveId || '') !== expectedArchive) throw new Error('seat-changed');
      const ref = record(id, feature, term);
      if (published !== undefined) {
        const current = (await transaction.get(ref)).data();
        if ((current?.text || '') !== (published?.text || '') ||
          (current?.updatedAt ? !published?.updatedAt || !current.updatedAt.isEqual(published.updatedAt) : Boolean(published?.updatedAt))) {
          throw new Error('record-changed');
        }
      }
      if (text === undefined) transaction.delete(ref);
      else transaction.set(ref, {text, updatedAt: stamp()});
    });
  }

  async function readDrafts(feature, students, term) {
    const { personalDrafts } = await import('./platform-records.js');
    return personalDrafts(store, db, auth.currentUser.uid, feature, students, term);
  }

  async function previewBatch(feature, students, term) {
    const [drafts, published] = await Promise.all([
      readDrafts(feature, students, term),
      Promise.all(students.map(student => store.getDocFromServer(record(student.id, feature, term?.id)))),
    ]);
    return students.map((student, index) => ({student, draft: drafts[student.id],
      published: published[index].data() || null}));
  }

  async function publishBatch(feature, rows, term) {
    const settled = await Promise.allSettled(rows.map(({student, draft, published}) =>
      changeRecord(student.id, feature, student.archiveId || '', draft, published, term)));
    return settled.map((result, index) => ({id: rows[index].student.id,
      ...result.status === 'rejected' && {error: result.reason.message}}));
  }

  const recent = (name, callback, error) => store.onSnapshot(
    store.query(list(name), store.orderBy('at', 'desc'), store.limit(50)),
    snap => callback(snap.docs.map(doc => ({id: doc.id, ...doc.data()}))), error);

  function watchNavigationAccount(user, callback, error) {
    const values = {};
    const refs = {
      policy: permissions,
      ...(user && {admin: document('admins', user.email), application: document('applications', user.uid)}),
    };
    const stops = Object.entries(refs).map(([key, ref]) => watchDocument(ref, data => {
      values[key] = data;
      if (!Object.keys(refs).every(name => name in values)) return;
      callback({user, admin: Boolean(values.admin), application: values.application, policy: values.policy});
    }, error));
    return () => stops.forEach(stop => stop());
  }

  function watchPlatformAccount(user, platform, callback, error) {
    return watchNavigationAccount(user, ({admin, application, policy}) => {
      callback({admin, allowed: application?.status === 'approved' && policy?.[application.role]?.[platform] === true});
    }, error);
  }

  function watchShared(id, callback, error) {
    const source = id === 'contact' ? list('entries') : document('classShared', 'chart');
    return store.onSnapshot(source, {includeMetadataChanges: true}, snap => {
      if (snap.metadata.fromCache) return;
      callback(id === 'contact' ? snap.docs.map(entry => entry.data()) : snap.data());
    }, error);
  }

  function watchDocument(ref, callback, error) {
    return store.onSnapshot(ref, {includeMetadataChanges: true}, snap => {
      if (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites) callback(snap.data());
    }, error);
  }

  return {
    watchUser: callback => authApi.onAuthStateChanged(auth, callback),
    semesters: semesterStorage(store, db, watchDocument, schoolTerms),
    schoolTerms,
    watchNavigationAccount, watchPlatformAccount, watchShared,
    signIn: () => authApi.signInWithPopup(auth, new authApi.GoogleAuthProvider()),
    signOut: () => authApi.signOut(auth),
    isAdmin: async email => (await store.getDoc(document('admins', email))).exists(),
    watchPolicy: (callback, error) => watchDocument(permissions, callback, error),
    watchApplication: (uid, callback, error) => watchDocument(document('applications', uid),
      data => callback(data ? {[uid]: data} : {}), error),
    watchBoundStudent: (id, callback, error) => watchDocument(roster(id),
      data => callback(data && {name: data.name, seat: data.seat}), error),
    watchApplications: (callback, error) => store.onSnapshot(list('applications'),
      snap => callback(Object.fromEntries(snap.docs.map(doc => [doc.id, doc.data()]))), error),
    apply,
    review,
    watchRoster: (callback, error) => store.onSnapshot(list('students'),
      snap => callback(Object.fromEntries(snap.docs.map(doc => [doc.id, doc.data()]))), error),
    nameStudent, archiveStudent, moveStudent,
    watchSlots: (callback, error) => store.onSnapshot(list('rosterSlots'),
      snap => callback(Object.fromEntries(snap.docs.map(doc => [doc.id, doc.data()]))), error),
    watchArchives: (callback, error) => store.onSnapshot(store.query(list('studentArchives'), store.orderBy('at', 'desc')),
      snap => callback(snap.docs.map(doc => ({id: doc.id, ...doc.data()}))), error),
    watchReviews: (callback, error) => recent('reviewEvents', callback, error),
    watchRosterEvents: (callback, error) => recent('rosterEvents', callback, error),
    readDraft: async (feature, student, term) => {
      const drafts = await readDrafts(feature, [student], term);
      return drafts[student.id];
    },
    previewBatch, publishBatch,
    readRecord: async (id, feature, term) =>
      (await store.getDocFromServer(record(id, feature, term))).data()?.text || '',
    watchRecord: (id, feature, callback, error, term) => watchDocument(record(id, feature, term),
      data => callback(data?.text || '', data?.updatedAt), error),
    watchRecordTime: (id, feature, callback, error, term) => watchDocument(record(id, feature, term),
      data => callback(data?.updatedAt || null), error),
    changeRecord,
    savePolicy: policy => store.setDoc(permissions, policy),
    watchPosts: (callback, error) => store.onSnapshot(store.query(list('previewPosts'),
      store.orderBy('createdAt', 'desc'), store.limit(40)), snap => callback(snap.docs.map(doc => doc.data())), error),
    addPost: text => store.addDoc(list('previewPosts'), {text, createdAt: store.serverTimestamp()}),
  };
}
