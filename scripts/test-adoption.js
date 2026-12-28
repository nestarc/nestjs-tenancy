#!/usr/bin/env node
// Fixed starter only. No user project, application script, or caller-supplied DB.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { parseArgs } = require('node:util');
const { Client } = require('pg');
const { withQuickstartDatabase } = require('./disposable-postgres');
const { release, starterRelease, tests: baseTests } = require('../dist/cli/adoption/contract');

const { values } = parseArgs({ options: { report: { type: 'string' } } });
const local = require.resolve('../dist/cli/index.js');
const starter = require.resolve('./create-starter.mjs');
const config = {
  ...require('../adoption/example.json'), worker: true,
  ...(starterRelease.version === release.version && { releaseIntegrity: starterRelease.integrity }),
};
const tests = [...baseTests, 'worker-retry'];
const runId = randomUUID();
const checks = Object.fromEntries(tests.map(key => [key, 'not_run']));
const report = {
  kind: 'nestarc.tenancy-verification', schemaVersion: 1, scope: 'disposable-starter',
  runId, package: release.name, version: starterRelease.version, integrity: starterRelease.integrity,
  releaseCommit: starterRelease.gitHead, plannerVersion: release.version, node: process.versions.node, tests: checks,
  integration: 'incomplete', startedAt: new Date().toISOString(),
};
let stage = 'prepare';

function passed(name) {
  assert.equal(checks[name], 'not_run');
  checks[name] = 'pass';
}

function call(file, args, cwd, status = 0, extra = {}) {
  const proc = spawnSync(process.execPath, [file, ...args], {
    cwd, encoding: 'utf8', timeout: 60_000, env: { ...process.env, ...extra },
  });
  if (proc.error) throw proc.error;
  assert.equal(proc.status, status, `Unexpected exit during ${stage}: ${proc.status}, expected ${status}`);
  return proc.stdout;
}

function readJson(file, args, cwd, kind, status = 0) {
  const data = JSON.parse(call(file, [...args, '--json'], cwd, status));
  assert.equal(data.kind, kind);
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.package, release.name);
  assert.equal(data.version, release.version);
  assert.equal(data.exitCode, status);
  assert.equal(data.integration, 'not_run');
  return data;
}

function prepare(dir) {
  call(starter, [dir], __dirname);
  const input = 'tenancy.adoption.json';
  const options = ['--config', input];
  const save = (name, body) => writeFileSync(join(dir, name), body);
  const read = name => readFileSync(join(dir, name), 'utf8');
  const fixture = createHash('sha256');
  for (const name of readdirSync(dir).sort()) fixture.update(name + '\0').update(read(name)).update('\0');
  report.fixtureDigest = fixture.digest('hex');
  report.runnerDigest = createHash('sha256').update(readFileSync(__filename)).digest('hex');
  save(input, JSON.stringify(config));
  stage = 'plan';
  const plan = readJson(local, ['plan', ...options], dir, 'nestarc.adoption-plan');
  assert.equal(plan.scope, 'project');
  assert.equal(plan.decision, 'candidate');
  assert.deepEqual(plan.requiredTests, tests);
  assert.deepEqual(plan.changes, { schema: 'no', policies: 'yes', backfill: 'no' });
  const preview = () => readJson(local, ['render', ...options], dir, 'nestarc.tenancy-preview');
  stage = 'render';
  const rendered = preview();
  assert.equal(rendered.applied, false);
  assert.deepEqual(rendered.tables, [{ model: 'Project', schema: 'public', table: 'projects' }]);
  report.tables = ['public.projects'];
  report.lockDigest = createHash('sha256').update(read('package-lock.json')).digest('hex');
  report.schemaDigest = createHash('sha256').update(read('schema.prisma')).digest('hex');
  report.configDigest = createHash('sha256').update(read(input)).digest('hex');
  const sql = rendered.files['tenancy-setup.sql'];
  save('tenancy-setup.sql', sql);
  // The starter's strict tsconfig includes this file alongside application sources.
  const moduleSetup = rendered.files['tenancy.module-setup.ts'];
  save('tenancy.module-setup.ts', moduleSetup);
  report.moduleDigest = createHash('sha256').update(moduleSetup).digest('hex');
  report.sqlDigest = createHash('sha256').update(sql).digest('hex');

  stage = 'clean-install';
  const env = { ...process.env, npm_config_force: 'false', npm_config_legacy_peer_deps: 'false' };
  execFileSync('npm', ['ci', '--strict-peer-deps', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir, env, stdio: 'inherit' });
  const pkg = JSON.parse(read('node_modules/@nestarc/tenancy/package.json'));
  const versions = JSON.parse(read('package-lock.json')).packages;
  assert.equal(pkg.version, starterRelease.version);
  assert.equal(versions['node_modules/' + release.name].integrity, starterRelease.integrity);
  assert.equal(createHash('sha256').update(read('package-lock.json')).digest('hex'), report.lockDigest);
  report.nest = versions['node_modules/@nestjs/core'].version;
  report.prisma = versions['node_modules/@prisma/client'].version;
  passed(stage);

  stage = 'strict-build';
  execFileSync('npm', ['run', 'build'], { cwd: dir, env, stdio: 'inherit' });
  assert.equal(JSON.parse(read('tsconfig.json')).compilerOptions.skipLibCheck ?? false, false);
  assert.match(read('dist/tenancy.module-setup.js'), /TenancyModule\.forRoot/);
  passed(stage);

  // Cross-check the local render against both the local and published validators.
  stage = 'policy-drift';
  const installed = join(dir, 'node_modules/@nestarc/tenancy/dist/cli/index.js');
  const schema = read('schema.prisma');
  const validate = (status) => {
    for (const bin of [installed, local]) {
      const output = call(bin, ['check'], dir, status);
      if (status === 1) assert.match(output, /Missing RLS policies for: .*invoices/);
      else assert.match(output, /in sync/);
    }
  };
  validate(0);
  save('schema.prisma', schema + '\nmodel Invoice {\n id String @id\n tenant_id String @db.Uuid\n @@map("invoices")\n}\n');
  validate(1);
  save('tenancy-setup.sql', preview().files['tenancy-setup.sql']);
  validate(0);
  save('schema.prisma', schema);
  save('tenancy-setup.sql', sql);
  validate(0);
  save(input, JSON.stringify({ ...config, policy: 'verified' }));
  report.policyDrift = { addedTable: 'invoices', exits: [0, 1, 0], validators: ['installed', 'checkout'] };
  const again = readJson(local, ['plan', ...options], dir, 'nestarc.adoption-plan');
  assert.equal(again.changes.policies, 'no');
  passed(stage);
  return { sql, installed };
}

async function verifyDatabase(dir, { sql, installed }, admin, port) {
  stage = 'database-setup';
  call(join(dir, 'node_modules/prisma/build/index.js'), ['db', 'push'], dir, 0,
    { QUICKSTART_ADMIN_DATABASE_URL: admin });
  const password = randomBytes(24).toString('hex');
  const connection = `postgresql://app_user:${password}@127.0.0.1:${port}/tenancy_quickstart`;
  const client = new Client({ connectionString: admin });
  await client.connect();
  try {
    report.postgres = (await client.query('SHOW server_version')).rows[0].server_version;
    await client.query(sql);
    await client.query(`ALTER ROLE app_user PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS`);
    const probe = status => JSON.parse(call(installed, [
      'doctor', '--json', '--active', '--role=app_user', '--table=public.projects',
      '--tenant-a=11111111-1111-4111-8111-111111111111',
      '--tenant-b=22222222-2222-4222-8222-222222222222',
    ], dir, status, { DATABASE_URL: connection }));
    stage = 'doctor-active';
    const empty = probe(1);
    assert.equal(empty.checks.find(c => c.id === 'probe.tenant_b')?.status, 'warn');
    report.emptyProbe = { exitCode: empty.exitCode, status: empty.status };
    await client.query(readFileSync(join(dir, 'seed.sql'), 'utf8'));
    const doctor = probe(0);
    assert.equal(doctor.schemaVersion, 1);
    assert.equal(doctor.exitCode, 0);
    assert.equal(doctor.status, 'healthy');
    assert.equal(doctor.target.activeProbe, true);
    assert.equal(doctor.target.role, 'app_user');
    assert.equal(doctor.target.schema + '.' + doctor.target.table, report.tables[0]);
    for (const id of ['no_context', 'tenant_a', 'tenant_b', 'cleanup_after_commit', 'cleanup_after_rollback']) {
      assert.equal(doctor.checks.find(c => c.id === 'probe.' + id)?.status, 'pass');
    }
    report.probes = doctor.summary;
    passed(stage);
  } finally { await client.end(); }

  // Import the known starter only after configuring our fresh restricted role.
  stage = 'authenticated-http';
  const previous = process.env.QUICKSTART_APP_DATABASE_URL;
  process.env.QUICKSTART_APP_DATABASE_URL = connection;
  let app;
  try {
    const { createApp } = require(join(dir, 'dist/app.js'));
    const { verify } = require(join(dir, 'dist/verify.js'));
    app = await createApp();
    await app.listen(0, '127.0.0.1');
    const inOrder = ['authenticated-http', 'cross-write', 'pool-reuse', 'rollback', 'worker-retry'];
    await verify(app, true, id => {
      assert.equal(id, stage);
      passed(id);
      stage = inOrder.find(key => checks[key] === 'not_run') ?? 'teardown';
    });
  } finally {
    if (previous === undefined) delete process.env.QUICKSTART_APP_DATABASE_URL;
    else process.env.QUICKSTART_APP_DATABASE_URL = previous;
    await app?.close();
  }
}

async function main() {
  const temp = mkdtempSync(join(tmpdir(), 'tenancy-adoption-'));
  try {
    const dir = join(temp, 'starter');
    const fixture = prepare(dir);
    stage = 'database-start';
    await withQuickstartDatabase((admin, port) => verifyDatabase(dir, fixture, admin, port));
    assert.ok(tests.every(id => checks[id] === 'pass'));
    report.integration = 'verified';
  } catch (error) {
    report.failureStage = stage;
    report.recovery = 'Discard this isolated trial. Review the failing stage before rerunning with a fresh database.';
    if (checks[stage] === 'not_run') checks[stage] = 'fail';
    report.integration = 'failed';
    console.error(`[adoption] ${stage} failed (${error.code ?? error.name}).`);
    process.exitCode = 1;
  } finally {
    rmSync(temp, { recursive: true, force: true });
    report.finishedAt = new Date().toISOString();
    const output = JSON.stringify(report, null, 2) + '\n';
    console.log(output);
    if (values.report) writeFileSync(values.report, output, { flag: 'wx' });
  }
}

void main();
