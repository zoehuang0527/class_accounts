import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { adaptPlatform, adaptRoleBoard } from './platform-adapters.mjs';
import { prepareTestHosting, validateTestProject } from './test-site.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const json = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const platforms = json('./platforms.json');
const testProject = process.argv[2] === '--test-project' ? validateTestProject(process.argv[3]) : '';
const output = resolve(project, testProject ? '.firebase/class-accounts-testing/site' : '.firebase/class-accounts-hosting');
const scratch = mkdtempSync(resolve(tmpdir(), 'class-platform-build-'));
mkdirSync(resolve(project, '.firebase'), { recursive: true });
const staged = mkdtempSync(resolve(project, '.firebase/class-accounts-hosting-'));

function git(args) {
  return execFileSync('git', args, {maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']});
}

function copyPlatform(name, {repository, revision}, target) {
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error('A full commit ID is required for class_' + name);
  let source = resolve((name === 'role' && process.env.CLASS_ROLE_SOURCE) || resolve(project, '../class_' + name));
  try {
    git(['-C', source, 'cat-file', '-e', revision + '^{commit}']);
  } catch {
    source = resolve(scratch, name);
    mkdirSync(source);
    git(['-C', source, 'init', '--quiet']);
    git(['-C', source, 'fetch', '--quiet', '--depth=1', repository, revision]);
  }
  mkdirSync(target, {recursive: true});
  const archive = git(['-C', source, 'archive', '--format=tar', revision, 'public']);
  execFileSync('tar', ['-xf', '-', '-C', target, '--strip-components=1'], {input: archive, env: {...process.env, LC_ALL: 'C'}});
  if (!existsSync(resolve(target, 'index.html'))) throw new Error('Missing class_' + name + ' public entry');
  console.log('Packaged class_' + name + ' at ' + revision);
}

const topicHeadings = {
  home: '<section class="page-heading">',
  role: '<section class="hero" aria-labelledby="page-title">',
  contact: '<section class="intro" aria-labelledby="page-title">',
  score: '<div class="page-heading">',
  homework: '<div class="page-heading">',
  chart: '<div class="page-title">',
  messageboard: '<section class="page-heading" aria-labelledby="board-title">',
  attendance: '<section class="hero" aria-labelledby="page-title">',
  award: '<section class="overview" aria-labelledby="overview-title">',
};

function addProductionDesign(path, platform) {
  const file = resolve(staged, path);
  const source = readFileSync(file, 'utf8');
  const heading = topicHeadings[platform];
  if (!source.includes(heading)) throw new Error('Missing topic heading for ' + platform);
  const theme = ['attendance', 'award'].includes(platform) ? 'native' : platform;
  let html = source
    .replace('</head>', '  <link rel="stylesheet" href="/class-navigation.css">\n' +
      '  <link rel="stylesheet" href="/class-topic.css">\n' +
      '  <script type="module" src="/class-navigation.js"></script>\n</head>')
    .replace(/<body(?=[ >])/, '<body data-class-nav="' + platform + '"')
    .replace(heading, heading.slice(0, -1) + ' data-topic-hero="' + theme + '">');
  if (platform === 'home') {
    html = html.replace(/^(      <form method="dialog" class="dialog-close">.*<\/form>\n      <h2 id="feature-title"><\/h2>)$/m,
      '      <header class="feature-heading" data-topic-hero="feature">\n$1\n      </header>');
  }
  writeFileSync(file, html);
}

try {
  cpSync(resolve(project, 'public'), staged, { recursive: true });
  const roles = resolve(staged, 'roles');
  copyPlatform('role', json('./class-role-lock.json'), roles);
  adaptRoleBoard(roles);
  for (const [name, folder] of Object.entries(platforms)) {
    const target = resolve(staged, 'platforms', name);
    copyPlatform(name, folder, target);
    adaptPlatform(target, name);
  }
  if (testProject) prepareTestHosting(project, staged, testProject);
  else {
    cpSync(resolve(project, 'navigation'), staged, {recursive: true});
    addProductionDesign('index.html', 'home');
    addProductionDesign('roles/index.html', 'role');
    for (const name of Object.keys(platforms)) addProductionDesign('platforms/' + name + '/index.html', name);
  }
  rmSync(output, {recursive: true, force: true});
  renameSync(staged, output);
} finally {
  rmSync(staged, {recursive: true, force: true});
  rmSync(scratch, {recursive: true, force: true});
}
