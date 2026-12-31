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
  const toolbar = /<header class="(?:site-header|topbar)">/;
  if (!toolbar.test(source)) throw new Error('Missing toolbar for ' + platform);
  let html = source
    .replace('</head>', '  <link rel="stylesheet" href="/class-navigation.css">\n' +
      '  <link rel="stylesheet" href="/class-topic.css">\n' +
      '  <script type="module" src="/class-navigation.js"></script>\n</head>')
    .replace(/<body(?=[ >])/, '<body data-class-nav="' + platform + '"')
    .replace(toolbar, header => header.slice(0, -1) + ' data-class-toolbar>')
    .replace(heading, heading.slice(0, -1) + ' data-topic-hero="' + platform + '">');
  if (platform === 'home') {
    html = html.replace('</head>', '  <link rel="stylesheet" href="/class-home.css">\n</head>');
    const overview = /    (<section id="today-panel"[\s\S]*?<\/section>)\n    (<section id="features"[\s\S]*?<\/section>)/;
    if (!overview.test(html)) throw new Error('Missing homepage overview panels');
    html = html.replace(overview, '    <div class="home-overview">\n    $2\n    $1\n    </div>');
    html = html.replace(/^(      <form method="dialog" class="dialog-close">.*<\/form>\n      <h2 id="feature-title"><\/h2>)$/m,
      '      <header class="feature-heading" data-topic-hero="feature">\n$1\n      </header>');
  }
  if (platform === 'award') {
    const views = /      <nav id="nav"[^>]*>[\s\S]*?<\/nav>\n/;
    const viewMarkup = html.match(views)?.[0];
    const roster = '      <div id="roster" class="workspace">';
    if (!viewMarkup || !html.includes(roster)) throw new Error('Missing award views or roster');
    html = html.replace(views, '').replace(roster, () => viewMarkup + roster);
  }
  if (platform === 'attendance') {
    const sidebar = /<aside class="sidebar"[^>]*>[\s\S]*?<\/aside>/;
    const signOut = html.match(/<button id="sign-out"[^>]*>.*?<\/button>/)?.[0];
    const account = '<span class="mode-chip" id="storage-mode">載入中</span>';
    if (!sidebar.test(html) || !signOut || !html.includes(account)) {
      throw new Error('Missing attendance sidebar or account controls');
    }
    html = html.replace(sidebar, '')
      .replace(account, '<div class="attendance-account">' + account + signOut + '</div>');
    const appFile = resolve(staged, path, '../app.js');
    const app = readFileSync(appFile, 'utf8')
      .replace(/^.*byId\('(?:daily|roster)-nav'\)\.disabled = .*\n/gm, '')
      .replace(/^  const dailyNav = .*\n(?:  dailyNav\..*\n){2}/m, '')
      .replace(/^byId\('daily-nav'\)\.addEventListener\([\s\S]*?^\}\);\n/m, '')
      .replace(/^byId\('roster-nav'\)\.addEventListener\(.*\n/m, '');
    if (app.includes("'daily-nav'") || app.includes("'roster-nav'")) {
      throw new Error('Attendance app still depends on its original navigation');
    }
    writeFileSync(appFile, app);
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
