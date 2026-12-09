const linksImport = "import { bySeat, projectGrades, stableGradeChanges, archiveFields } from '/student-links.js';\n";

export function adaptGrades(root, platform, {edit, replace}) {
  edit(root, 'data.js', source => replace(source, 'length: 30', 'length: 36'));
  edit(root, 'firebase.js', source => {
    source = linksImport + source;
    source = replace(source, "entries: collection(db, 'entries'),", "entries: collection(db, 'entries'),\n    roster: collection(db, 'students'),");
    source = replace(source, 'let stopRole;', 'let stopRole;\n  let roster = {};');
    source = replace(source, "const progress = new Map", `roster = bySeat(snapshots.get('roster').map(({key, data}) => ({id: key, ...data})));
        callbacks.roster(Object.keys(roster));
        const projected = name => snapshots.get(name).map(({key, data}) => ({key, data: projectGrades(data, roster)}));
        const progress = new Map`);
    source = replace(source, "snapshots.get('contact').map", "projected('contact').map");
    source = replace(source, "const archives = snapshots.get('archives');", "const archives = projected('archives');");
    source = replace(source, "const manual = snapshots.get('manual');", "const manual = projected('manual');");
    // Archive/restore continues to use the original source maps in addition to stable cells.
    source = replace(source, 'transaction.set(archive, archiveSnapshot(fields, serverTimestamp()));',
      'transaction.set(archive, {...archiveSnapshot(fields, serverTimestamp()), ...archiveFields(fields)});');
    source = replace(source, "fields.statuses = progress.data()?.statuses ?? {};", "Object.assign(fields, archiveFields(progress.data() || {}));")
      .replace("fields.scores = progress.data()?.scores ?? {};", '');
    source = source.replace("...examClassification(saved) });", "...examClassification(saved), ...archiveFields(saved) });")
      .replace("{ category, title, detail, dueDate, statuses });", "{ category, title, detail, dueDate, statuses, ...archiveFields(saved) });");
    if (platform === 'score') {
      source = replace(source, 'update: (item, changes) => setDoc(doc(sources[item.source], item.id), changes, { merge: true }),',
        'update: (item, changes) => saveCells(item, changes),');
      source = replace(source, 'submitAll: (item) => runTransaction(db, async (transaction) => {',
        'submitAll: (item) => {\n      const currentRoster = roster;\n      return runTransaction(db, async transaction => {');
      source = replace(source, "const statuses = submittedChanges(saved.data()?.statuses);",
        "const statuses = submittedChanges(projectGrades(saved.data() || {}, currentRoster).statuses);");
      source = replace(source, 'if (Object.keys(statuses).length) transaction.set(target, { statuses }, { merge: true });',
        "const values = await stableGradeChanges(transaction, doc, db, currentRoster, {statuses});\n      if (Object.keys(values).length) transaction.set(target, values, {merge: true});");
      source = replace(source, '    }),\n    archive:', '      });\n    },\n    archive:');
    } else {
      source = replace(source, 'update: (item, statuses) => setDoc(doc(sources[item.source], item.id), { statuses }, { merge: true }),',
        'update: (item, statuses) => saveCells(item, {statuses}),');
    }
    source = replace(source, '  return {\n    signIn:', `  function saveCells(item, changes) {
    const currentRoster = roster;
    return runTransaction(db, async transaction => {
      const values = await stableGradeChanges(transaction, doc, db, currentRoster, changes);
      if (Object.keys(values).length) transaction.set(doc(sources[item.source], item.id), values, {merge: true});
    });
  }

  return {
    signIn:`);
    return source;
  });
  edit(root, 'app.js', source => {
    source = replace(source, 'loading: true };', 'loading: true, activeSeats: new Set(students) };');
    source = replace(source, 'store = connect(config, emulate, {', 'store = connect(config, emulate, {\n      roster: seats => { state.activeSeats = new Set(seats); },');
    if (platform === 'score') {
      source = replace(source, "score.disabled = state.busy || isArchive || status === 'absent';",
        "score.disabled = !state.activeSeats.has(student) || state.busy || isArchive || status === 'absent';");
      source = source.replace('correction.disabled = state.busy || isArchive;',
        'correction.disabled = !state.activeSeats.has(student) || state.busy || isArchive;');
    } else {
      source = replace(source, 'select.disabled = state.busy || isArchive;',
        'select.disabled = !state.activeSeats.has(student) || state.busy || isArchive;');
      source = source.replace('將 30 位學生的狀態設為已交', '將名冊上的學生標記為已交')
        .replace('已將 30 位學生標記為已交。', '已將名冊上的學生標記為已交。');
    }
    return source;
  });
}

export function adaptAttendance(root, {edit, replace}) {
  edit(root, 'storage.js', source => {
    source = replace(source, "const studentRef = (uid, seat) => doc(db, 'users', uid, 'students', String(seat));",
      "const studentRef = id => doc(db, 'students', id);");
    source = replace(source, "onSnapshot(collection(db, 'users', uid, 'students'), snapshot => {\n        callback(snapshot.docs.map(entry => entry.data()));",
      "onSnapshot(collection(db, 'students'), snapshot => {\n        callback(snapshot.docs.flatMap(entry => entry.data().name ? [{id: entry.id, name: entry.data().name, seat: Number(entry.data().seat)}] : []));");
    source = replace(source, /    async addStudent\(uid, student\) \{[\s\S]*?    saveAttendance,/, `    async addStudent() { location.assign('/#student-roster'); },
    async removeStudent() { location.assign('/#student-roster'); },
    saveAttendance,`);
    source = replace(source, 'transaction.get(studentRef(uid, student.seat))', 'transaction.get(studentRef(student.id))');
    return replace(source, 'active?.id !== student.id', '!active?.name');
  });
}

export function adaptAward(root, {edit, replace}) {
  edit(root, 'store.js', source => {
    source = "import { legacySeat } from '/student-links.js';\n" + source;
    source = replace(source, "const adjustments = sdk.collection(db, 'classrooms', uid, 'adjustments');",
      `const adjustments = sdk.collection(db, 'classrooms', uid, 'adjustments');
  let roster = [];
  let balances;
  function balanceFor(student, balances) {
    const current = balances.find(item => item.id === student.id);
    if (current) return current;
    const old = legacySeat(student);
    const candidates = old ? balances.filter(item => !item.archived && String(item.seat) === old &&
      item.name === student.name && !item.id.startsWith('student-') && !item.id.startsWith('seat-')) : [];
    return candidates.length === 1 ? candidates[0] : {points: 0};
  }`);
    source = replace(source, /      const stopStudents = sdk.onSnapshot\([\s\S]*?      const stopHistory/, `      const publish = () => {
        if (!balances) return;
        onStudents(roster.map(student => ({...balanceFor(student, balances), ...student, archived: false})));
      };
      const stopRoster = sdk.onSnapshot(sdk.collection(db, 'students'), snap => {
        roster = snap.docs.flatMap(doc => doc.data().name ? [{...doc.data(), id: doc.id, seat: Number(doc.data().seat)}] : []);
        publish();
      }, onError);
      const stopStudents = sdk.onSnapshot(students, snap => {
        balances = snap.docs.map(doc => ({...doc.data(), id: doc.id}));
        publish();
      }, onError);
      const stopHistory`);
    source = replace(source, 'stopStudents();', 'stopRoster();\n        stopStudents();');
    source = replace(source, /    add\(name, seat\) \{[\s\S]*?    adjust\(ids, delta, reason\) \{/, `    async add() { location.assign('/#student-roster'); },
    async archive() { location.assign('/#student-roster'); },
    setPet(id, petId) {
      return sdk.runTransaction(db, async transaction => {
        const ref = sdk.doc(students, id);
        const existing = (await transaction.get(ref)).data();
        const profile = (await transaction.get(sdk.doc(db, 'students', id))).data();
        if (!profile?.name) throw new Error('這位學生已封存。');
        const base = existing || balanceFor({...profile, id}, balances || []);
        transaction.set(ref, {name: profile.name, seat: Number(profile.seat), points: base.points,
          archived: false, pet: petById(petId).id});
      });
    },
    adjust(ids, delta, reason) {`);
    source = replace(source, /        const participants = snapshots.map[\s\S]*?        transaction.set\(adjustment,/, `        const profiles = await Promise.all(ids.map(id => transaction.get(sdk.doc(db, 'students', id))));
        const participants = profiles.map((profile, index) => {
          const data = profile.data();
          if (!data?.name) return null;
          const student = {...data, id: profile.id, seat: Number(data.seat)};
          return {...(snapshots[index].data() || balanceFor(student, balances || [])), ...student, archived: false};
        });
        validateAdjustment(participants, delta);
        studentRefs.forEach((ref, index) => {
          const {name, seat, points, pet} = participants[index];
          transaction.set(ref, {name, seat, points: points + delta, archived: false, ...(pet ? {pet} : {})});
        });
        transaction.set(adjustment,`);
    return source;
  });
}

export function adaptRoles(root, {edit, replace}) {
  edit(root, 'firebase.js', source => {
    source = "import {readSeat} from '/student-links.js';\nimport {connect} from '/firebase-preview.js';\n" + source;
    source = replace(source, "const boardRef = store.doc(db, 'classRoleBoards', 'current');",
      "const boardRef = store.doc(db, 'classRoleBoards', 'current');\n  let studentIds = {};");
    source = replace(source, ".filter(({ id, seat }) => typeof seat === 'string' && /^[1-9]\\d{0,2}$/.test(seat) && id === 'seat-' + seat);",
      ".filter(({ name }) => name);");
    source = replace(source, "callback(Object.fromEntries(students.map(({ seat, name }) => [seat, name || ''])));",
      "studentIds = Object.fromEntries(students.map(({seat, id}) => [seat, id]));\n      callback({...Object.fromEntries(Array.from({length: 36}, (_, index) => [String(index + 1), ''])),\n        ...Object.fromEntries(students.map(({seat, name}) => [seat, name]))});");
    source = replace(source, 'saveBoard: (createBoard, change, seat) =>\n      store.runTransaction',
      'saveBoard: (createBoard, change, seat) => {\n      const expected = studentIds[seat];\n      return store.runTransaction');
    source = replace(source, /        if \(seat\) \{[\s\S]*?        transaction.set\(boardRef, board\);/, `        const studentId = seat ? await readSeat(transaction, store.doc, db, seat) : '';
        if (seat && (!studentId || studentId !== expected)) throw new Error('roster-seat-missing');
        const board = snapshot.exists() ? snapshot.data() : createBoard();
        const before = {...board.assignments};
        const assignees = {...board.assignees};
        change(board);
        for (const role of Object.keys(before)) {
          if (!Object.hasOwn(board.assignments, role)) delete assignees[role];
        }
        for (const [role, selected] of Object.entries(board.assignments)) {
          if (selected !== before[role] && selected === seat) assignees[role] = studentId;
        }
        transaction.set(boardRef, {...board, assignees});`);
    source = replace(source, '      }),\n    saveNames:', '      });\n    },\n    saveNames:');
    return replace(source, /    saveNames: async \(names\) => \{[\s\S]*?    \},/, `    saveNames: async names => {
      const accounts = await connect();
      for (const [seat, name] of names) await accounts.nameStudent(seat, name, '', undefined);
    },`);
  });
}

export function adaptChart(root, {edit, replace}) {
  edit(root, 'assets/v3/firebase.mjs', source => {
    source = "import { reconcileChart } from '/student-links.js';\n" + source;
    source = replace(source, 'doc, getFirestore, onSnapshot, runTransaction', 'collection, doc, getFirestore, onSnapshot, runTransaction');
    source = replace(source, '  return {\n    onUser:', `  let roster = [];
  return {
    onUser:`);
    source = replace(source, /    watch: \(uid, onChart, onError\) => onSnapshot\([\s\S]*?    change:/, `    watch: (uid, onChart, onError) => {
      let chart;
      let ready = false;
      const render = () => {
        if (ready && chart) onChart(reconcileChart(chart, roster, COLUMNS), false);
      };
      const stopRoster = onSnapshot(collection(db, 'students'), {includeMetadataChanges: true}, snapshot => {
        if (snapshot.metadata.fromCache) return;
        roster = snapshot.docs.filter(doc => doc.data().name).map(doc => ({...doc.data(), id: doc.id}));
        ready = true;
        render();
      }, onError);
      const stopChart = onSnapshot(chartRef(uid), {includeMetadataChanges: true}, snapshot => {
        if (snapshot.metadata.fromCache) return;
        chart = snapshot.exists() ? expandChart(snapshot.data()) : {students: {}, seats: []};
        render();
      }, onError);
      return () => { stopRoster(); stopChart(); };
    },
    change:`);
    source = replace(source, '      const change = prepareChange(snapshot.exists() ? snapshot.data() : createChart(), action);',
      `      if (!['move', 'undo'].includes(action.type)) throw new Error('請在班級權限中心的學生名冊編輯學生。');
      const current = await Promise.all(roster.map(student => transaction.get(doc(db, 'students', student.id))));
      const profiles = current.filter(person => person.data()?.name).map(person => ({...person.data(), id: person.id}));
      const stored = snapshot.exists() ? expandChart(snapshot.data()) : {students: {}, seats: []};
      const change = prepareChange(reconcileChart(stored, profiles, COLUMNS), action);`);
    return source;
  });
}
