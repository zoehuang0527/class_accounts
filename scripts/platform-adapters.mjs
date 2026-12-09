import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { adaptAttendance, adaptAward, adaptGrades, adaptRoles, adaptChart } from './student-platform-adapters.mjs';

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
    edit(root, 'storage.js', source => replace(source,
      'signIn(email, password) { return authApi.signInWithEmailAndPassword(auth, email, password); }',
      "signIn() { location.assign('/'); }"));
  }
  if (platform === 'award') {
    edit(root, 'store.js', source => replace(source, 'login: (email, password) => authSdk.signInWithEmailAndPassword(auth, email, password)',
      "login: () => location.assign('/')"));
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
  if (platform === 'attendance') adaptAttendance(root, editors);
  if (platform === 'award') adaptAward(root, editors);
  if (platform === 'chart') adaptChart(root, editors);
  for (const file of readdirSync(root, {recursive: true}).filter(file => /\.m?js$/.test(file))) {
    edit(root, file, source => source.replaceAll(/firebasejs\/\d+\.\d+\.\d+/g, 'firebasejs/12.6.0'));
  }
}

export function adaptRoleBoard(root) {
  adaptRoles(root, {edit, replace});
}
