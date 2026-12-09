import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const entry = new URL('./platforms.json', import.meta.url);
const platforms = JSON.parse(readFileSync(entry, 'utf8'));
const origin = 'https://class-accounts-zoe-20261206.web.app';
const projects = new Map();
const selected = process.argv.slice(2);
if (selected.some(name => !Object.hasOwn(platforms, name))) {
  throw new Error('Use only names from scripts/platforms.json.');
}
for (const [name, {site, project}] of Object.entries(platforms)) {
  if (selected.length && !selected.includes(name)) continue;
  if (!projects.has(project)) projects.set(project, []);
  projects.get(project).push({
    site, public: 'redirect',
    redirects: [{source: '**', destination: origin + '/?platform=' + name, type: 302}],
  });
}

function deploy(project, hosting) {
  const dir = mkdtempSync(join(tmpdir(), 'class-platform-redirect-'));
  mkdirSync(join(dir, 'redirect'));
  writeFileSync(join(dir, 'redirect', 'index.html'),
    '<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><a href="' + origin + '">班級權限中心</a></html>');
  writeFileSync(join(dir, 'firebase.json'), JSON.stringify({hosting}));
  return new Promise((resolve, reject) => {
    const child = spawn('firebase', ['deploy', '--only', 'hosting', '--project', project, '--non-interactive'],
      {cwd: dir, env: {...process.env, CI:'1'}, stdio:'inherit'});
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error('Redirect deployment failed for ' + project + ' (exit ' + code + ')'));
    });
  }).finally(() => rmSync(dir, {recursive:true, force:true}));
}

const results = await Promise.allSettled([...projects].map(([project, hosting]) => deploy(project, hosting)));
for (const result of results) {
  if (result.status === 'rejected') {
    console.error(result.reason.message);
    process.exitCode = 1;
  }
}
