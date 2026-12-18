import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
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
  rmSync(output, {recursive: true, force: true});
  renameSync(staged, output);
} finally {
  rmSync(staged, {recursive: true, force: true});
  rmSync(scratch, {recursive: true, force: true});
}
