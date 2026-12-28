#!/usr/bin/env node
// Synthetic app facts, real non-interactive CLI. No project installation or DB.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { parseArgs } = require('node:util');
const Ajv = require('ajv');
const { valid } = require('semver');
const { release, tests } = require('../dist/cli/adoption/contract');
const { cases, base } = require('../test/adoption/plan-cases.json');
const validate = new Ajv({ allErrors: true }).compile(require('../adoption/plan.schema.json'));
const example = require('../adoption/example.json');
const schema = readFileSync(join(__dirname, '../examples/quickstart/schema.prisma'), 'utf8');
const cli = require.resolve('../dist/cli/index.js');
const { values } = parseArgs({ options: { report: { type: 'string' } } });

function snapshot(dir) {
  return readdirSync(dir).sort().map(name => [name,
    createHash('sha256').update(readFileSync(join(dir, name))).digest('hex')]);
}

function exercise(dir, { id, patch, expected, reason }) {
  const facts = { ...base, ...patch };
  const config = { ...example };
  for (const key of [...Object.keys(example), 'node']) {
    if (key in facts) config[key] = facts[key] ?? undefined;
  }
  if (facts.ownership === 'backfill-reviewed') config.backfillModels = ['Project'];
  const versions = { ...base.versions, ...patch.versions };
  if (facts.mode === 'upgrade') versions[release.name] = facts.installed;
  const manifest = { name: 'orders-api', dependencies: {}, scripts: { preinstall: 'exit 99' } };
  const lock = { lockfileVersion: 3, packages: { '': manifest } };
  for (const [name, version] of Object.entries(versions)) {
    if (!version) continue;
    manifest.dependencies[name] = version;
    if (valid(version)) lock.packages['node_modules/' + name] = { version };
  }
  const write = (name, data) => writeFileSync(join(dir, name),
    typeof data === 'string' ? data : JSON.stringify(data));
  write('package.json', manifest);
  write('package-lock.json', lock);
  write('tsconfig.json', { compilerOptions: { module: facts.module, moduleResolution: facts.moduleResolution } });
  write('schema.prisma', facts.ownership === 'mapped' ? schema : schema.replace(/^.*tenant_id.*\n/gm, ''));
  write('trial.json', config);
  write('.env', 'DATABASE_URL=unreadable-marker');
  write('prisma.config.ts', 'throw new Error("do not execute the target")');

  function run(command) {
    const before = snapshot(dir);
    const result = spawnSync(process.execPath, [
      cli, command, '--config', 'trial.json', '--target', release.version, '--json',
    ], { cwd: dir, encoding: 'utf8', env: {}, timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.ifError(result.error);
    assert.deepEqual(snapshot(dir), before, id);
    assert.equal(result.stderr, '', id);
    assert.ok(!result.stdout.includes('unreadable-marker') && !result.stdout.includes(dir), id);
    const data = JSON.parse(result.stdout);
    assert.equal(data.exitCode, result.status, id);
    assert.equal(data.version, release.version, id);
    assert.equal(data.integration, 'not_run', id);
    return data;
  }
  if (facts.policy === 'verified') {
    const preview = run('render');
    assert.equal(preview.applied, false);
    write('tenancy-setup.sql', preview.files['tenancy-setup.sql']);
  }
  const plan = run('plan');
  assert.ok(validate(plan), id + ': ' + JSON.stringify(validate.errors));
  assert.equal(plan.decision, expected, id);
  assert.ok(plan.issues.some(issue => issue.code === reason), id);
  assert.deepEqual(plan.requiredTests, expected === 'candidate'
    ? [...tests, ...(facts.worker ? ['worker-retry'] : [])] : [], id);
  if (id === 'multiple') assert.ok(plan.issues.some(i => i.code === 'MEMBERSHIP_UNKNOWN'));
  if (id === 'upgrade') assert.deepEqual(plan.changes, { schema: 'no', policies: 'no', backfill: 'no' });
  if (id === 'column') assert.deepEqual(plan.changes, { schema: 'yes', policies: 'yes', backfill: 'yes' });
  if (id === 'new') {
    for (const bad of [{ decision: 'review' }, { integration: 'verified' }, { requiredTests: [] },
      { scope: 'simulation' }, { exitCode: 11 }, { version: '0.16.7' }, { changes: { ...plan.changes, schema: 'unknown' } }]) {
      assert.equal(validate({ ...plan, ...bad }), false, JSON.stringify(bad));
    }
  }
  return { id, decision: plan.decision, exitCode: plan.exitCode, reason, changes: plan.changes };
}

assert.equal(cases.length, 24);
assert.equal(new Set(cases.map(c => c.id)).size, cases.length);
const results = cases.map(test => {
  const dir = mkdtempSync(join(tmpdir(), 'tenancy-plan-'));
  try { return exercise(dir, test); }
  finally { rmSync(dir, { recursive: true, force: true }); }
});
const counts = Object.fromEntries(['candidate', 'skip', 'blocked', 'review']
  .map(key => [key, results.filter(result => result.decision === key).length]));
const report = {
  kind: 'nestarc.tenancy-regression', schemaVersion: 1, package: release.name, version: release.version,
  scope: 'synthetic-projects', integration: 'not_run', command: 'plan', counts, results,
};
console.log('[adoption] Real CLI passed', results.length, 'read-only fixture cases', counts);
if (values.report) writeFileSync(values.report, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
