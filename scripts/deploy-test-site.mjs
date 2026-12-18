import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classroomCloud } from './test-site.mjs';
import { baseline } from '../testing/reset-data.js';
import { prefix } from '../testing/firestore-scope.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const project = classroomCloud;
const build = resolve(root, '.firebase/class-accounts-testing');
const require = createRequire(import.meta.url);
const fromFirebase = path => require('firebase-tools/lib/' + path);
const {getGlobalDefaultAccount} = fromFirebase('auth');
const {requireAuth} = fromFirebase('requireAuth');
const {getRulesetContent, listAllReleases} = fromFirebase('gcp/rules');
const {Client} = fromFirebase('apiv2');

const account = getGlobalDefaultAccount();
if (!account?.user?.email) throw new Error('Sign in with the Firebase CLI first.');
await requireAuth({project, user:account.user, tokens:account.tokens});

const release = (await listAllReleases(project)).find(item => item.name === 'projects/' + project + '/releases/cloud.firestore');
if (!release) throw new Error('Cannot find the current Classroom Cloud Firestore rules.');
const files = await getRulesetContent(release.rulesetName);
if (files.length !== 1) throw new Error('Expected a single existing Firestore rules file.');
mkdirSync(build, {recursive:true});
writeFileSync(resolve(build, 'existing-cloud.rules'), files[0].content);

execFileSync(process.execPath, ['scripts/build-hosting.mjs', '--test-project', project], {cwd:root, stdio:'inherit'});
const firebase = resolve(root, 'node_modules/.bin/firebase');
const firebaseArgs = ['--project', project, '--config', resolve(build, 'firebase.json'), '--non-interactive'];
const command = (name, args) => execFileSync(firebase, [name, ...firebaseArgs, ...args], {cwd:root, stdio:'inherit'});

const {body: provider} = await new Client({urlPrefix:'https://identitytoolkit.googleapis.com', apiVersion:'v2'})
  .get('projects/' + project + '/defaultSupportedIdpConfigs/google.com', {headers:{'x-goog-user-project':project}});
if (!provider.enabled) throw new Error('Google Sign-In is disabled on Classroom Cloud.');

const client = new Client({urlPrefix:'https://firestore.googleapis.com', apiVersion:'v1'});
const docs = 'projects/' + project + '/databases/(default)/documents';
const entries = [...baseline, ['admins/' + account.user.email, {}]];
const nameOf = path => docs + '/' + prefix + path;
const {body: results} = await client.post(docs + ':batchGet', {documents:entries.map(([path]) => nameOf(path))});
const missing = new Set(results.map(result => result.missing).filter(Boolean));
const valueOf = value => typeof value === 'string' ? {stringValue:value} : typeof value === 'boolean' ?
  {booleanValue:value} : {mapValue:{fields:fieldsOf(value)}};
const fieldsOf = value => Object.fromEntries(Object.entries(value).map(([key, item]) => [key, valueOf(item)]));
const writes = entries.filter(([path]) => missing.has(nameOf(path))).map(([path, data]) => ({
  update:{name:nameOf(path), fields:fieldsOf(data)}, currentDocument:{exists:false},
}));
const policy = results.find(result => result.found?.name === nameOf('settings/permissions'))?.found;
if (policy) {
  const roles = Object.entries(baseline.get('settings/permissions')).filter(([role]) => {
    const fields = policy.fields?.[role]?.mapValue?.fields;
    return fields && !Object.hasOwn(fields, 'semester');
  });
  if (roles.length) {
    const semesterPolicy = Object.fromEntries(roles.map(([role, values]) => [role, {semester:values.semester}]));
    writes.push({update:{name:policy.name, fields:fieldsOf(semesterPolicy)},
      updateMask:{fieldPaths:roles.map(([role]) => role + '.semester')}, currentDocument:{updateTime:policy.updateTime}});
  }
}

const latest = (await listAllReleases(project)).find(item => item.name === release.name);
if (latest?.rulesetName !== release.rulesetName) throw new Error('Existing rules changed during preparation. Retry this command.');
command('deploy', ['--only', 'firestore:rules,firestore:indexes']);
if (writes.length) await client.post(docs + ':commit', {writes});
console.log('QA roster, permissions and administrator are available in the dedicated namespace.');
command('deploy', ['--only', 'hosting']);
