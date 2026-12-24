import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from 'pg';

const mode = process.argv[2];
if (mode !== 'test' && mode !== 'serve') throw new Error('Use npm test or npm start.');

const project = 'tenancy-starter-' + randomUUID();
function compose(...args) {
  return execFileSync('docker', ['compose', '-f', 'compose.yaml', '-p', project, ...args], {
    env: { ...process.env, QUICKSTART_PG_PORT: '0' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

async function prepareDatabase() {
  compose('up', '-d', '--wait', '--wait-timeout', '90');
  const binding = compose('port', 'postgres', '5432');
  if (!/^127\.0\.0\.1:\d+$/.test(binding)) throw new Error('Unexpected database binding: ' + binding);

  // Only operate on the database started for this run. Ignore inherited URLs.
  const admin = 'postgresql://quickstart_admin:quickstart_admin@' + binding + '/tenancy_quickstart';
  process.env.QUICKSTART_APP_DATABASE_URL = 'postgresql://quickstart_app:quickstart_app@' + binding + '/tenancy_quickstart';
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'db', 'push'], {
    env: { ...process.env, QUICKSTART_ADMIN_DATABASE_URL: admin },
    stdio: 'inherit',
  });

  const client = new Client({ connectionString: admin });
  await client.connect();
  try {
    for (const file of ['setup.sql', 'seed.sql']) await client.query(readFileSync(file, 'utf8'));
  } finally {
    await client.end();
  }
}

const stopped = new Promise(resolve => {
  process.once('SIGINT', resolve);
  process.once('SIGTERM', resolve);
});

console.log('Disposable Compose project: ' + project);
let app;
try {
  await prepareDatabase();
  // Load the app only after the temporary database URL is known.
  const { createApp } = await import('./dist/app.js');
  const { verify } = await import('./dist/verify.js');
  app = await createApp();
  await app.listen(mode === 'test' ? 0 : 3000, '127.0.0.1');
  const url = (await app.getUrl()) + '/projects';
  await verify(url, mode === 'test');
  if (mode === 'serve') {
    console.log('Ready at ' + url + ' — press Ctrl+C to stop and discard this demo database.');
    await stopped;
  }
} finally {
  try {
    await app?.close();
  } finally {
    compose('down', '--volumes');
  }
}
