import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('..', import.meta.url));
const accountsPublic = resolve(project, 'public');
const rolesPublic = resolve(process.env.CLASS_ROLE_SOURCE || resolve(project, '../class_role'), 'public');
const output = resolve(project, '.firebase/class-accounts-hosting');

for (const file of ['index.html', 'app.js', 'firebase.js', 'roster-csv.js']) {
  if (!existsSync(resolve(rolesPublic, file))) {
    throw new Error('Missing class_role/public/' + file + '. Set CLASS_ROLE_SOURCE to the class_role checkout.');
  }
}
rmSync(output, { recursive: true, force: true });
mkdirSync(dirname(output), { recursive: true });
cpSync(accountsPublic, output, { recursive: true });
cpSync(rolesPublic, resolve(output, 'roles'), { recursive: true });
