// These tests own the entire cluster. Never accept a caller's database URL.
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join, isAbsolute } = require('node:path');
const { Client } = require('pg');
const { ROOT, compose } = require('./quickstart');

async function freePort() {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function withLocalDatabase(bin, work) {
  if (!isAbsolute(bin)) throw new Error('TENANCY_PG_BIN must be an absolute PostgreSQL bin directory.');
  const port = await freePort();
  const temp = mkdtempSync(join(tmpdir(), 'tenancy-pg-'));
  const cluster = join(temp, 'data');
  const password = randomBytes(24).toString('hex');
  const auth = join(temp, 'pw');
  const run = (program, args) => execFileSync(join(bin, program), args, {
    cwd: temp, env: { PATH: process.env.PATH, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  let started = false;
  try {
    writeFileSync(auth, password, { mode: 0o600 });
    run('initdb', ['-D', cluster, '-U', 'quickstart_admin', '--pwfile', auth, '-E', 'UTF8',
      '--no-locale', '--auth-local=trust', '--auth-host=scram-sha-256', '--no-sync']);
    run('pg_ctl', ['-D', cluster, '-l', join(temp, 'postgres.log'), '-w',
      '-o', `-h 127.0.0.1 -p ${port} -c unix_socket_directories=''`, 'start']);
    started = true;
    const origin = `postgresql://quickstart_admin:${password}@127.0.0.1:${port}`;
    const client = new Client({ connectionString: origin + '/postgres' });
    await client.connect();
    try {
      await client.query('CREATE DATABASE tenancy_quickstart');
    } finally { await client.end(); }
    return await work(origin + '/tenancy_quickstart', port);
  } finally {
    if (started) run('pg_ctl', ['-D', cluster, '-m', 'fast', '-w', 'stop']);
    rmSync(temp, { recursive: true, force: true });
  }
}

async function withQuickstartDatabase(work) {
  if (process.env.TENANCY_PG_BIN) return withLocalDatabase(process.env.TENANCY_PG_BIN, work);
  const project = `tenancy-quickstart-${process.pid}-${randomBytes(4).toString('hex')}`;
  const env = { ...process.env, QUICKSTART_PG_PORT: '0' };
  let primaryError;
  try {
    compose(['up', '-d', '--wait', '--wait-timeout', '90'], env, project);
    const binding = execFileSync('docker', [
      'compose', '-f', join(ROOT, 'examples', 'quickstart', 'compose.yaml'),
      '-p', project, 'port', 'postgres', '5432',
    ], { env, encoding: 'utf8' }).trim();
    const port = /^127\.0\.0\.1:(\d+)$/.exec(binding)?.[1];
    if (!port) throw new Error('Unexpected database binding.');
    return await work(`postgresql://quickstart_admin:quickstart_admin@127.0.0.1:${port}/tenancy_quickstart`, Number(port));
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try { compose(['down', '--volumes'], env, project); }
    catch (error) {
      if (!primaryError) throw error;
      console.error(`Cleanup also failed for owned Compose project ${project}`);
    }
  }
}

module.exports = { withQuickstartDatabase };
