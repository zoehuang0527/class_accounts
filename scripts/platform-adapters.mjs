import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { adaptGrades, adaptRoles, adaptChart } from './student-platform-adapters.mjs';

function edit(root, file, transform) {
  const path = resolve(root, file);
  writeFileSync(path, transform(readFileSync(path, 'utf8')));
}

function replace(source, before, after) {
  if (!(typeof before === 'string' ? source.includes(before) : before.test(source))) {
    throw new Error('Pinned platform no longer contains: ' + before);
  }
  return source.replace(before, after);
}

export function adaptPlatform(root, platform) {
  edit(root, 'index.html', html => {
    html = replace(html, /<script type="module" src="(?:\.\/|\/)?((?:assets\/v3\/)?app\.(?:mjs|js))"><\/script>/,
      '<script type="module" src="/platform-entry.js" data-platform="' + platform + '" data-entry="$1"></script>');
    html = replace(html, '<body>', '<body hidden>');
    html = replace(html, '</head>', '  <link rel="stylesheet" href="/platform-entry.css">\n</head>');
    html = replace(html, '</body>', '  <p id="central-access" role="status" hidden></p>\n</body>');
    if (platform === 'chart' || platform === 'contact') html = html.replaceAll('href="/', 'href="./');
    return html;
  });

  if (['contact', 'score', 'homework'].includes(platform)) {
    edit(root, 'firebase.js', source => {
      source = replace(source, 'doc(db, \'members\', ' + (platform === 'contact' ? 'uid' : 'user.uid') + ')',
        "doc(db, 'admins', auth.currentUser.email)");
      source = replace(source, 'signIn: (email, password) => signInWithEmailAndPassword(auth, email, password)',
        "signIn: () => location.assign('/')");
      return platform === 'contact'
        ? replace(source, "const role = snapshot.data()?.role;", "const role = snapshot.exists() ? 'teacher' : null;")
        : replace(source, "const isTeacher = snapshot.data()?.role === 'teacher';", "const isTeacher = snapshot.exists();");
    });
  }
  if (platform === 'score' || platform === 'homework') {
    edit(root, 'app.js', source => replace(source, "'class-contact-zoe-20261206'", "'class-accounts-zoe-20261206'"));
  }
  if (platform === 'attendance') {
    edit(root, 'firebase-config.js', () =>
      "const response = await fetch('/__/firebase/init.json');\n" +
      "if (!response.ok) throw new Error('Firebase config unavailable');\n" +
      "export const firebaseConfig = await response.json();\n");
  }
  if (platform === 'contact') {
    edit(root, 'firebase.js', source =>
      "import { platformTerm, termPath } from '/school-terms.js';\n" +
      source.replace(/doc\(db, '((?:score|homework)(?:ContactProgress|Archives))', (id|archiveKey)\)/g,
        "doc(db, ...termPath(platformTerm.id, '$1', $2))"));
  }
  if (platform === 'attendance') {
    edit(root, 'storage.js', source =>
      "import { platformTerm, termPath } from '/school-terms.js';\n" +
      replace(source, "doc(db, 'users', uid, 'days', date)", "doc(db, ...termPath(platformTerm.id, 'users', uid, 'days', date))"));
    edit(root, 'app.js', source => {
      source = "import { platformTerm } from '/school-terms.js';\n" + source;
      source = replace(source, "  byId('attendance-date').max = today;\n  if (followToday) selectDate(today);",
        "  const last = platformTerm.end || platformTerm.before;\n" +
        "  byId('attendance-date').max = last && last < today ? last : today;\n" +
        "  if (platformTerm.start) byId('attendance-date').min = platformTerm.start;\n" +
        "  if (followToday) selectDate(byId('attendance-date').max);");
      source = replace(source, '  else selectDate(state.today);', "  else selectDate(byId('attendance-date').max);");
      source = replace(source, 'date > state.today ||', "date > byId('attendance-date').max || date < byId('attendance-date').min ||");
      source = replace(source, 'if (state.date !== state.today) selectDate(state.today);',
        "if (state.date !== byId('attendance-date').max) selectDate(byId('attendance-date').max);");
      source = replace(source, 'return state.date !== state.today || state.loadError', 'return !platformTerm.writable || state.date !== state.today || state.loadError');
      return replace(source, "byId('history-add').hidden = !history ||", "byId('history-add').hidden = !platformTerm.writable || !history ||");
    });
  }
  if (platform === 'award') {
    edit(root, 'store.js', source => {
      source = "import { platformTerm, termPath } from '/school-terms.js';\n" +
        source.replace(/sdk\.(doc|collection)\(db, ('classrooms', uid, '[^']+'(?:, '[^']+')?)\)/g,
          'sdk.$1(db, ...termPath(platformTerm.id, $2))');
      source = replace(source, '      let base, roster, growth, records;', '      let base, roster, growth, records, fallbackRoster;');
      source = replace(source, '          const shared = centralPortal ? await sharedStudents() : [];',
        "          const shared = !platformTerm.writable\n" +
        "            ? ((await sdk.getDocFromServer(sdk.doc(db, 'schoolTermRosters', platformTerm.id))).data()?.students || [])\n" +
        "              .map(student => ({...student, seat:Number(student.seat)}))\n" +
        "            : centralPortal ? await sharedStudents() : [];");
      source = replace(source, '          await sdk.runTransaction(db, async transaction => {\n            const latest',
        '          fallbackRoster = rosterFromStudents(start);\n          if (platformTerm.writable) await sdk.runTransaction(db, async transaction => {\n            const latest');
      return replace(source, '          roster = snapshot.data();', '          roster = snapshot.data() ?? fallbackRoster;');
    });
  }
  if (platform === 'messageboard') {
    edit(root, 'firebase-board.js', source => replace(source, 'admin: token.claims.admin === true',
      "admin: (await getDocFromServer(doc(db, 'admins', token.claims.email))).exists()"));
  }
  if (platform === 'chart') {
    edit(root, 'assets/v3/firebase.mjs', source => replace(source,
      'transaction.set(ref, { ...change.after, columns: COLUMNS });',
      `const chart = { ...change.after, columns: COLUMNS };
      transaction.set(ref, chart);
      transaction.set(doc(db, 'classShared', 'chart'), {
        columns: COLUMNS, seats: chart.seats.map(id => chart.students[id]?.number ?? null)
      });`));
  }
  const editors = {edit, replace};
  if (platform === 'score' || platform === 'homework') adaptGrades(root, platform, editors);
  if (platform === 'chart') adaptChart(root, editors);
  for (const file of readdirSync(root, {recursive: true}).filter(file => /\.m?js$/.test(file))) {
    edit(root, file, source => source.replaceAll(/firebasejs\/\d+\.\d+\.\d+/g, 'firebasejs/12.6.0'));
  }
}

export function adaptRoleBoard(root) {
  edit(root, 'index.html', source => replace(source,
    'href="/">班級權限中心</a>', 'href="/">回班級首頁</a>'));
  edit(root, 'app.js', source => replace(source, "      byId('accounts-link').hidden = true;\n", ''));
  adaptRoles(root, {edit, replace});
}
