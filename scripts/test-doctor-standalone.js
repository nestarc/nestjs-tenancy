#!/usr/bin/env node
// No host NestJS app, Prisma client, runtime imports, or supplied DB credentials.
// Use an owned disposable cluster, the built CLI (or an installed package),
// and optionally a separately installed published CLI for the regression control.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { parseArgs } = require('node:util');
const { Client } = require('pg');
const { withQuickstartDatabase } = require('./disposable-postgres');

const { values } = parseArgs({ options: {
  'package-dir': { type: 'string' }, 'reference-dir': { type: 'string' }, report: { type: 'string' },
} });
const pkg = resolve(values['package-dir'] || join(__dirname, '..'));
const reference = values['reference-dir'] && resolve(values['reference-dir']);
const cli = dir => join(dir, 'dist/cli/index.js');
const read = path => readFileSync(path, 'utf8');
const digest = text => createHash('sha256').update(text).digest('hex');
const schema = read(join(__dirname, '../test/adoption/doctor.prisma'));
const sample = read(join(pkg, 'adoption/doctor.json'));
const report = {
  node: process.version, schemaDigest: digest(schema), sampleDigest: digest(sample),
  package: JSON.parse(read(join(pkg, 'package.json'))).name,
  mode: values['package-dir'] ? 'installed' : 'checkout',
};
assert.equal(report.package, '@nestarc/tenancy');
const work = mkdtempSync(join(tmpdir(), 'rls-standalone-'));
const save = (name, body) => writeFileSync(join(work, name), body);

function invoke(dir, args, expected, url) {
  const child = spawnSync(process.execPath, [cli(dir), ...args], {
    cwd: work, timeout: 30000, encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: work, ...(url && { DATABASE_URL: url }) },
  });
  if (child.error) throw child.error;
  assert.equal(child.signal, null);
  assert.ok(!/postgres(?:ql)?:\/\//i.test(child.stdout + child.stderr), 'Unexpected URL in CLI output');
  assert.ok(!url || !(child.stdout + child.stderr).includes(new URL(url).password), 'Unexpected credential in output');
  assert.equal(child.status, expected, `${args[0]} exited ${child.status}, expected ${expected}`);
  if (args[0] === 'check') return child.status;
  assert.equal(child.stderr.trim(), '');
  const data = JSON.parse(child.stdout);
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.exitCode, expected);
  return data;
}

function checkGrants() {
  save('schema.prisma', schema);
  save('doctor.json', sample);
  const { parseModels } = require(join(pkg, 'dist/cli/prisma-schema-parser'));
  const { generateSetupSql } = require(join(pkg, 'dist/cli/templates/setup-sql'));
  const options = { models: parseModels(schema), dbSettingKey: 'app.current_tenant',
    sharedModels: ['Country'], tenantIdField: 'tenant_id' };
  const full = 'GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."countries" TO app_user;';
  const select = 'GRANT SELECT ON "public"."countries" TO app_user;';
  const original = generateSetupSql(options);
  const edited = original.replace(full, select);
  const pinned = generateSetupSql({ ...options, readOnlySharedModels: ['Country'] });
  assert.ok(original.includes(full) && edited.includes(select) && pinned.includes(select));
  const check = (setup, expected, dir = pkg) => {
    save('tenancy-setup.sql', setup);
    return invoke(dir, ['check'], expected);
  };
  report.editedSqlDigest = digest(edited);
  if (reference) {
    const meta = JSON.parse(read(join(reference, 'package.json')));
    assert.equal(meta.name, report.package);
    assert.equal(meta.version, '0.17.0');
    report.reference = { version: meta.version,
      exits: [check(original, 0, reference), check(edited, 1, reference), check(original, 0, reference)] };
  }
  report.grantExits = [check(original, 0), check(edited, 0), check(original, 0)];
  report.pinnedExits = [check(pinned, 0), check(pinned.replace(select, full), 1), check(pinned, 0)];
  save('schema.prisma', schema + '\nmodel Charge {\n  id Int @id\n  tenant_id String\n}\n');
  report.missingPolicyExit = check(pinned, 1);
  save('schema.prisma', schema);
  return pinned;
}

function verifyHealthy(data) {
  assert.equal(data.status, 'healthy');
  assert.equal(data.summary.tables.healthy, 2);
  assert.deepEqual(data.results.map(r => r.target.schema + '.' + r.target.table), ['public.orders', 'public.invoices']);
  for (const result of data.results) {
    assert.equal(result.target.role, 'app_user');
    for (const id of ['no_context', 'tenant_a', 'tenant_b', 'cleanup_after_commit', 'cleanup_after_rollback']) {
      assert.equal(result.checks.find(check => check.id === 'probe.' + id)?.status, 'pass');
    }
  }
  return data.summary;
}

async function test(admin, port, setup) {
  const password = randomBytes(24).toString('hex');
  const url = `postgresql://app_user:${password}@127.0.0.1:${port}/tenancy_quickstart`;
  const owner = new Client({ connectionString: admin });
  const app = new Client({ connectionString: url });
  const manifest = ['--manifest=doctor.json', '--active'];
  const prisma = ['--from-prisma', '--shared-models=Country', '--role=app_user', '--active', '--tenant-a=A', '--tenant-b=B'];
  const doctor = (args, expected = 0, dir = pkg) => invoke(dir, ['doctor', ...args, '--json'], expected, url);
  await owner.connect();
  try {
    report.postgres = (await owner.query('SHOW server_version')).rows[0].server_version;
    await owner.query(`
      CREATE TABLE orders (id integer PRIMARY KEY, tenant_id text NOT NULL, writes integer NOT NULL DEFAULT 0);
      CREATE TABLE invoices (id integer PRIMARY KEY, tenant_id text NOT NULL, number text NOT NULL, amount integer NOT NULL, UNIQUE (tenant_id, number));
      CREATE TABLE countries (code text PRIMARY KEY);
      CREATE SEQUENCE country_seq OWNED BY countries.code;
      INSERT INTO countries VALUES ('KR');
      INSERT INTO orders (id, tenant_id) VALUES (1, 'A'), (2, 'B');
      INSERT INTO invoices VALUES (1, 'A', '1', 10);
    `);
    await owner.query(setup);
    await owner.query(`ALTER ROLE app_user PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS`);
    await app.connect();
    const sharedGrants = async () => (await app.query(`SELECT
      has_table_privilege('public.countries', 'SELECT') AS readable,
      has_any_column_privilege('public.countries', 'INSERT, UPDATE')
        OR has_table_privilege('public.countries', 'DELETE, TRUNCATE') AS writable,
      has_sequence_privilege('public.country_seq', 'USAGE, SELECT, UPDATE') AS sequence_access`)).rows[0];
    report.shared = await sharedGrants();
    assert.deepEqual(report.shared, { readable: true, writable: false, sequence_access: false });
    assert.equal((await app.query('SELECT code FROM countries')).rows[0].code, 'KR');
    await assert.rejects(app.query("INSERT INTO countries VALUES ('US')"), { code: '42501' });
    // A narrower GRANT does not erase an existing column-level privilege.
    await owner.query('GRANT UPDATE (code) ON public.countries TO app_user');
    await owner.query(setup);
    assert.equal((await sharedGrants()).writable, true);
    await owner.query('REVOKE UPDATE (code) ON public.countries FROM app_user');
    assert.deepEqual(await sharedGrants(), report.shared);
    report.columnGrantDetected = true;
    const missing = doctor(prisma, 1);
    assert.equal(missing.status, 'warning');
    assert.equal(missing.results[1].checks.find(c => c.id === 'probe.tenant_b').status, 'warn');
    report.emptyTenant = { status: missing.status, exitCode: missing.exitCode };
    const unclassified = doctor(['--from-prisma', '--role=app_user'], 2);
    assert.equal(unclassified.error.code, 'INVALID_MANIFEST');
    report.unclassifiedExit = unclassified.exitCode;
    await owner.query("INSERT INTO invoices VALUES (2, 'B', '1', 20)");
    const snapshot = async () => (await owner.query(`SELECT
      (SELECT json_agg(o ORDER BY id) FROM orders o) AS orders,
      (SELECT json_agg(i ORDER BY id) FROM invoices i) AS invoices,
      (SELECT json_agg(c ORDER BY code) FROM countries c) AS countries`)).rows;
    const before = await snapshot();
    report.manifest = verifyHealthy(doctor(manifest));
    report.fromPrisma = verifyHealthy(doctor(prisma));
    if (reference) report.reference.manifest = verifyHealthy(doctor(manifest, 0, reference));
    assert.deepEqual(report.manifest, report.fromPrisma);
    assert.deepEqual(await snapshot(), before);
    report.rowsUnchanged = true;
    await owner.query('ALTER TABLE invoices NO FORCE ROW LEVEL SECURITY');
    const drift = doctor(prisma, 1);
    assert.equal(drift.status, 'unhealthy');
    assert.deepEqual(drift.results.map(result => result.status), ['healthy', 'unhealthy']);
    report.appliedDrift = { status: drift.status, exitCode: drift.exitCode };
  } finally {
    await app.end();
    await owner.end();
  }
}

async function main() {
  try {
    const setup = checkGrants();
    await withQuickstartDatabase((admin, port) => test(admin, port, setup));
    console.log(JSON.stringify(report, null, 2));
    if (values.report) writeFileSync(values.report, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error instanceof assert.AssertionError ? error : `Standalone doctor test failed (${error.code || error.name}).`);
  process.exitCode = 1;
});
