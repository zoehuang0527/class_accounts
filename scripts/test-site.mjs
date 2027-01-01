import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { resetCollections, resetGroups } from '../testing/reset-data.js';
import { prefix } from '../testing/firestore-scope.js';

const production = 'class-accounts-zoe-20261206';
export const classroomCloud = 'classroom-cloud-7338a';
const defaultDatabase = '(default)';

export function validateTestProject(projectId) {
  if (projectId !== classroomCloud && !/^(demo-)?class-accounts-(qa|test|staging)-[a-z0-9-]+[a-z0-9]$/.test(projectId ?? '')) {
    throw new Error('Use a dedicated class-accounts QA, test or staging project ID.');
  }
  return projectId;
}

export function testRules(source) {
  // Existing access remains in force. During a reset only the lease owner can write reset data.
  const existing = source.replace(/^([ \t]*)allow read, write: if ([^;]+);/gm,
    '$1allow read: if $2;\n$1allow write: if $2;')
    .replace(/allow ((?:create|update|delete|write)(?:, (?:create|update|delete|write))*): if\s+([^;]+);/g,
      'allow $1: if !testResetActive() && ($2);');
  const resetAccess = resetCollections.map(([path]) => `    match /${path}/{documentId} {
      allow delete: if testResetOwner();
    }`).join('\n');
  const resetQueries = resetGroups.map(group => `    match /{parent=**}/${group}/{documentId} {
      allow list: if admin();
    }`).join('\n');
  const testOnlyRules = `
    function testResetPath() {
      return /databases/$(database)/documents/testMaintenance/reset;
    }

    function testResetActive() {
      return exists(testResetPath()) && get(testResetPath()).data.startedAt + duration.value(10, 'm') > request.time;
    }

    function testResetOwner() {
      return admin() && testResetActive() && get(testResetPath()).data.uid == request.auth.uid;
    }

    match /testMaintenance/reset {
      allow get: if admin();
      allow create, update: if admin() && !testResetActive() &&
        request.resource.data.keys().hasOnly(['uid', 'token', 'startedAt']) &&
        request.resource.data.uid == request.auth.uid && request.resource.data.token is string &&
        request.resource.data.startedAt == request.time;
      allow delete: if admin() && resource.data.uid == request.auth.uid;
    }

    match /students/{id} {
      allow create, update: if testResetOwner() && id.matches('^seat-([1-9]|[12][0-9]|3[0-6])$');
    }
    match /settings/permissions {
      allow create, update: if testResetOwner();
    }
${resetAccess}
${resetQueries}
`;
  const names = ['admins', 'testMaintenance', 'schoolTerms', ...resetGroups];
  const collectionSegments = new RegExp('/(' + names.join('|') + ')(?=/|\\s|$)', 'g');
  return existing.replace(/\n  }\s*}\s*$/, () => testOnlyRules + '  }\n}\n')
    .replace(/match \/[^\s]+|\/databases\/\$\(database\)\/documents\/[^\s;,)]*(?:\)[^\s;,)]*)*/g,
      path => path.replace(collectionSegments, '/' + prefix + '$1'))
    .replaceAll('/schoolTerms/$(', '/' + prefix + 'schoolTerms/$(')
    .replace(/'((?:score|homework)(?:ContactProgress|ManualItems|Archives))'/g, "'" + prefix + "$1'")
    .replace(/prefix\(\) \+ '(Archives|ManualItems|ContactProgress)'/g, "'" + prefix + "' + prefix() + '$1'");
}

function combineRules(legacy, testing) {
  const start = "rules_version = '2';\nservice cloud.firestore {";
  if (!legacy.startsWith(start) || !testing.startsWith(start) || !legacy.trimEnd().endsWith('}')) {
    throw new Error('The current Classroom Cloud rules have an unexpected format.');
  }
  const existing = legacy.replace(/\n  \/\/ BEGIN CLASS ACCOUNTS QA\n[\s\S]*?\n  \/\/ END CLASS ACCOUNTS QA\n/, '\n');
  return existing.trimEnd().slice(0, -1) + '\n  // BEGIN CLASS ACCOUNTS QA\n' +
    testing.slice(start.length).trimEnd().slice(0, -1).trimEnd() + '\n  // END CLASS ACCOUNTS QA\n}\n';
}

export function prepareTestHosting(projectRoot, site, projectId) {
  validateTestProject(projectId);
  const build = resolve(projectRoot, '.firebase/class-accounts-testing');
  mkdirSync(build, {recursive: true});
  cpSync(resolve(projectRoot, 'testing'), resolve(site, 'testing'), {recursive: true});
  const edit = (file, transform) => {
    const path = resolve(site, file);
    writeFileSync(path, transform(readFileSync(path, 'utf8')));
  };
  for (const file of readdirSync(site, {recursive: true}).filter(file => file.endsWith('index.html'))) {
    edit(file, source => source.replace('<body data-class-nav=', '<body data-class-test data-class-nav='));
  }
  for (const file of ['roles/app.js', 'platforms/homework/app.js', 'platforms/score/app.js']) {
    edit(file, source => source.replaceAll(production, projectId));
  }
  for (const file of readdirSync(site, {recursive: true}).filter(file => /\.m?js$/.test(file) && !file.startsWith('testing/'))) {
    edit(file, source => source
      .replaceAll('https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js', '/testing/firestore.js')
      .replaceAll(/import\((?:sdk|sdkBase) \+ '\/?firebase-firestore\.js'\)/g, "import('/testing/firestore.js')"));
  }
  edit('firebase-preview.js', source => source.replace('  const config = await response.json();',
    '  const config = await response.json();\n  if (config.projectId !== ' + JSON.stringify(projectId) + ') throw new Error("Unexpected Firebase project");'));
  edit('platforms/attendance/index.html', source => source.replace('https://' + production + '.web.app/', '/'));
  edit('platform-entry.js', source => source.replace("back.textContent = '回班級首頁';", "back.textContent = '回班級首頁（測試環境）';"));
  edit('roles/index.html', source => source.replace('>回班級首頁</a>', '>回班級首頁（測試環境）</a>'));
  edit('index.html', source => source.replace('</head>', '  <script type="module" src="/testing/test-site.js"></script>\n</head>'));
  writeFileSync(resolve(site, 'testing/project.js'), 'export const projectId = ' + JSON.stringify(projectId) + ';\n');
  const testing = testRules(readFileSync(resolve(projectRoot, 'firestore.rules'), 'utf8'));
  const rules = projectId === classroomCloud
    ? combineRules(readFileSync(resolve(build, 'existing-cloud.rules'), 'utf8'), testing) : testing;
  writeFileSync(resolve(build, 'firestore.rules'), rules);
  const indexes = readFileSync(resolve(projectRoot, 'firestore.indexes.json'), 'utf8')
    .replaceAll(/"collectionGroup": "([^"]+)"/g, '"collectionGroup": "' + prefix + '$1"');
  writeFileSync(resolve(build, 'firestore.indexes.json'), indexes);
  const config = JSON.parse(readFileSync(resolve(projectRoot, 'firebase.json'), 'utf8'));
  config.hosting = {...config.hosting, public: 'site', site: projectId};
  delete config.hosting.predeploy;
  config.emulators = {auth: {port: 9197}, firestore: {port: 8187}, ui: {enabled: false}};
  config.firestore.database = defaultDatabase;
  writeFileSync(resolve(build, 'firebase.json'), JSON.stringify(config, null, 2) + '\n');
}
