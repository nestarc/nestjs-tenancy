import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = process.argv[2];
if (!destination || process.argv.length !== 3) {
  console.error('Usage: npm run starter -- ../my-tenancy-api');
  process.exit(1);
}

const target = resolve(destination);
// A new directory and an explicit list keep local secrets, generated clients
// and repository-only tooling out of the application.
try {
  mkdirSync(target);
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.error('Choose a new directory. The destination already exists: ' + target);
  process.exit(1);
}

const sources = {
  '.': ['LICENSE', '.nvmrc'],
  'examples/quickstart': [
    'app.ts', 'auth.ts', 'database.ts', 'schema.prisma', 'prisma.config.ts',
    'compose.yaml', 'setup.sql', 'seed.sql',
  ],
  'examples/starter': [
    '.gitignore', 'package.json', 'package-lock.json', 'tsconfig.json',
    'README.md', 'run.mjs', 'verify.ts',
  ],
};
for (const [directory, files] of Object.entries(sources)) {
  for (const file of files) copyFileSync(join(root, directory, file), join(target, file));
}
// Never copy registry credentials or other local npm configuration.
writeFileSync(join(target, '.npmrc'), 'engine-strict=true\n');

console.log('Created ' + basename(target) + ' in ' + target);
console.log('In that directory, run npm ci and then npm start.');
