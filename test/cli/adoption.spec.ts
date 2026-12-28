import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../src/cli';
import { release, starterRelease, tests } from '../../src/cli/adoption/contract';
import { renderSetup } from '../../src/cli/init';
import { parseModels } from '../../src/cli/prisma-schema-parser';

const example = require('../../adoption/example.json');
const starter = require('../../examples/starter/package-lock.json').packages;
const app = require('../../examples/starter/package.json');
const schema = readFileSync('examples/quickstart/schema.prisma', 'utf8');
const tsconfig = '{ // standard NestJS 12\n "compilerOptions":{"module":"nodenext","moduleResolution":"NodeNext",},}';
const other = '\nmodel Invoice {\n  id Int @id\n  orgId String @map("tenant_id")\n}\n';
const global = '\nmodel Country {\n  id Int @id\n}\n';
const name = 'adoption.json';
const secret = 'do-not-echo-this';
let dir: string;
let packages: Record<string, any>;
type Data = Record<string, any>;

function put(file: string, data: unknown) {
  writeFileSync(join(dir, file), typeof data === 'string' ? data : JSON.stringify(data));
}
function drop(file: string) {
  rmSync(join(dir, file));
}
function config(changes: Data = {}) {
  put(name, { ...example, ...changes });
}
function update() {
  put('package.json', packages['']);
  put('package-lock.json', { lockfileVersion: 3, packages });
}
function projectAdd(id: string, v: string, extra: Data = {}) {
  packages[''].dependencies[id] = v;
  packages['node_modules/' + id] = { version: v, ...extra };
}
async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const status = await runCli(args, {}, { log: x => out.push(x), error: x => err.push(x) });
  expect([...out, ...err].join()).not.toContain(secret);
  return { status, out, err };
}
async function json(command = 'plan', args = ['--config', name], expected = 0) {
  const res = await run([command, '--project', dir, ...args, '--json']);
  expect(res.out).toHaveLength(1);
  expect(res.err).toEqual([]);
  const data = JSON.parse(res.out[0]);
  expect(data).toEqual(expect.objectContaining({ schemaVersion: 1, exitCode: expected }));
  expect(res.status).toBe(expected);
  return data;
}
async function decision(code: string, status = 12) {
  const data = await json('plan', undefined, status);
  expect(data.issues).toEqual(expect.arrayContaining([expect.objectContaining({ code })]));
  expect(data.integration).toBe('not_run');
  expect(data.scope).toBe('project');
  if (status) expect(data.requiredTests).toEqual([]);
  return data;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'adoption-'));
  packages = structuredClone(starter);
  delete packages[''].dependencies[release.name];
  delete packages['node_modules/' + release.name];
  update();
  config();
  put('tsconfig.json', tsconfig);
  put('schema.prisma', schema);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('offline adoption', () => {
  it('uses a release snapshot tied to the actual starter consumer', () => {
    const pkg = starter['node_modules/' + release.name];
    expect(release.version).toBe(require('../../package.json').version);
    expect(app.dependencies[release.name]).toBe(starterRelease.version);
    const { engines, peerDependencies, peerDependenciesMeta, integrity, version } = starterRelease;
    expect(pkg).toMatchObject({ engines, peerDependencies, peerDependenciesMeta, integrity, version });
    expect(starterRelease.gitHead).toMatch(/^[\da-f]{40}$/);
  });

  it('needs no install, never executes app code or loads .env, and preserves all bytes', async () => {
    put('.env', 'DATABASE_URL=' + secret);
    put('prisma.config.ts', 'throw new Error("target code ran")');
    put('index.js', 'throw new Error("target code ran")');
    packages[''].scripts = { preinstall: 'exit 99' };
    update();
    function snapshot() { return readdirSync(dir).map(file => [file, readFileSync(join(dir, file), 'utf8')]); }
    const before = snapshot();
    const plan = await json('plan', ['--config=./adoption.json', '--target=' + release.version]);
    expect(plan).toMatchObject({
      kind: 'nestarc.adoption-plan', package: release.name, version: release.version,
      decision: 'candidate', integration: 'not_run', requiredTests: tests,
      changes: { schema: 'no', backfill: 'no', policies: 'yes' },
    });
    const rendered = await json('render');
    expect(rendered).toMatchObject({
      kind: 'nestarc.tenancy-preview', applied: false, integration: 'not_run',
      tables: [{ model: 'Project', table: 'projects', schema: 'public' }],
    });
    const fromWizard = renderSetup(parseModels(schema), { ...example.setup, sharedModels: [] });
    expect(rendered.files).toEqual({ 'tenancy-setup.sql': fromWizard.sql, 'tenancy.module-setup.ts': fromWizard.moduleSetup });
    expect(snapshot()).toEqual(before);
  });

  it('requires explicit facts and reports missing inputs without running code', async () => {
    const data = await json('plan', [], 12);
    expect(data.decision).toBe('review');
    expect(data.issues.map((i: Data) => i.code)).toEqual(expect.arrayContaining([
      'GOAL_UNKNOWN', 'ARCHITECTURE_UNKNOWN', 'PROOF_UNKNOWN', 'RELEASE_UNKNOWN',
      'MEMBERSHIP_UNKNOWN', 'DEPENDENCY_UNKNOWN', 'ROLE_UNKNOWN', 'TRANSACTIONS_UNKNOWN',
      'WORKER_UNKNOWN', 'CLASSIFY_MODELS', 'POLICY_UNKNOWN',
    ]));
    await json('render', [], 2);
    config({ release: 'preview', worker: true });
    await decision('RELEASE_UNKNOWN');
    config({ release: 'unresolved', membership: 'unknown' });
    await decision('MEMBERSHIP_UNKNOWN');
    config({ worker: true, transactions: 'none' });
    expect((await json()).requiredTests).toEqual([...tests, 'worker-retry']);
  });

  it.each([
    [{ goal: 'audit' }, 'OTHER_GOAL'],
    [{ architecture: 'database-per-tenant' }, 'WRONG_ARCHITECTURE'],
    [{ existingProof: 'complete' }, 'REUSE_EXISTING'],
  ] as const)('skips %j before inspecting unrelated files', async (fields, code) => {
    config(fields);
    put('package-lock.json', 'not JSON');
    expect(await decision(code, 10)).toMatchObject({ decision: 'skip', changes: { schema: 'n/a', policies: 'n/a', backfill: 'n/a' } });
  });

  it.each([
    [{ node: '24.21.0' }, 'NODE_RANGE'],
    [{ role: 'owner' }, 'ROLE_UNSAFE'],
    [{ role: 'bypassrls' }, 'ROLE_UNSAFE'],
    [{ role: 'superuser' }, 'ROLE_UNSAFE'],
    [{ migration: 'forbidden' }, 'MIGRATION_FORBIDDEN'],
    [{ dependencies: 'forbidden' }, 'DEPENDENCY_FORBIDDEN'],
    [{ transactions: 'legacy' }, 'MIGRATE_TRANSACTIONS'],
  ] as const)('blocks %j without discarding missing facts', async (fields, code) => {
    config({ ...fields, membership: undefined });
    expect(await decision(code, 11)).toMatchObject({ decision: 'blocked', issues: expect.arrayContaining([expect.objectContaining({ code: 'MEMBERSHIP_UNKNOWN' })]) });
  });

  it('works without a tsconfig for Nest 11, and detects peer and client drift', async () => {
    drop('tsconfig.json');
    await decision('MODULE_REVIEW');
    put('tsconfig.json', { extends: './base.json' });
    await decision('MODULE_REVIEW');
    put('tsconfig.json', { compilerOptions: { module: 'commonjs' } });
    await decision('MODULE_REVIEW');
    projectAdd('@nestjs/common', '11.2.8');
    update();
    await decision('NEST_PAIR');
    projectAdd('@nestjs/core', '11.2.8');
    update();
    await decision('VERSION_ACCEPTED', 0);
    packages['node_modules/prisma'].version = '7.0.0';
    update();
    await decision('PRISMA_PAIR');
    projectAdd('@nestjs/cache-manager', '12.0.1');
    update();
    await decision('PEER_RANGE', 11);
  });

  it('checks installed optional reverse peers from arbitrary packages even when they are not on our list', async () => {
    for (const [pkg, v, required] of [
      ['@nestarc/soft-delete', '0.7.6', '^0.15.0 || ^0.16.0'],
      ['@nestarc/inbox', '0.2.0', '^0.16.2'],
      ['other-consumer', '1.0.2', '<0.17.0'],
    ]) {
      projectAdd(pkg, v, { peerDependencies: { [release.name]: required }, peerDependenciesMeta: { [release.name]: { optional: true } } });
      update();
      expect((await decision('REVERSE_PEER', 11)).issues).toContainEqual({
        code: 'REVERSE_PEER', source: pkg + '@' + v, observed: release.version, expected: required, level: 'blocked',
      });
    }
  });

  it('distinguishes compatible, malformed and ambiguous reverse peers without leaking raw specs', async () => {
    projectAdd('helper', '1.0.0', { peerDependencies: { [release.name]: '>=0.1' } });
    update();
    await decision('PEER_ACCEPTED', 0);
    packages['node_modules/helper'].peerDependencies[release.name] = 'git+https://' + secret;
    update();
    await decision('REVERSE_UNKNOWN');
    packages['node_modules/helper'].peerDependencies = false;
    update();
    await decision('REVERSE_UNKNOWN');
    packages['node_modules/helper'].peerDependencies = {};
    packages['node_modules/bar/node_modules/helper'] = { version: '1.0.0', peerDependencies: { [release.name]: '*' } };
    update();
    await decision('REVERSE_UNKNOWN');
  });

  it('guards reviewed exclusions even if reverse metadata is absent or stale', async () => {
    projectAdd('@nestarc/inbox', '0.2.0');
    update();
    await decision('REVERSE_PEER', 11);
    projectAdd('@nestarc/inbox', '0.3.0');
    update();
    await decision('REVERSE_UNKNOWN');
    projectAdd('@nestarc/inbox', '0.3.0', { peerDependencies: { [release.name]: '>=0.17' } });
    update();
    await decision('PEER_ACCEPTED', 0);
    put('npm-shrinkwrap.json', {});
    await decision('PROJECT_LAYOUT');
  });

  it('never infers compatibility from stale specs, absent peers, or duplicate versions', async () => {
    put('package.json', { dependencies: { example: '^1' } });
    await decision('STALE_LOCK');
    delete packages['node_modules/@nestjs/core'];
    update();
    await decision('VERSION_UNKNOWN');
    projectAdd('@nestjs/core', '12.7.6');
    delete packages[''].dependencies.rxjs;
    update();
    await decision('INDIRECT_PEER');
    packages['node_modules/foo/node_modules/rxjs'] = { version: '7.0.0' };
    update();
    await decision('MULTIPLE_RESOLUTIONS');
    packages[''].dependencies.rxjs = 'npm:other@7';
    update();
    await decision('PACKAGE_ALIAS');
    packages[''].dependencies.rxjs = 'file:../../' + secret;
    update();
    await decision('SPEC_MISMATCH');
    packages[''].dependencies['@nestarc/tenancy'] = '^0.16';
    update();
    await decision('REVERSE_UNKNOWN');
    await decision('VERSION_UNKNOWN');
    projectAdd(release.name, '0.9.0');
    update();
    await decision('PATH_UNKNOWN');
  });

  it('keeps an unresolved installed version distinct from an absent dependency', async () => {
    config({ dependencies: 'forbidden' });
    packages['node_modules/' + release.name] = { version: release.version };
    update();
    await decision('INDIRECT_PEER');
    packages[''].dependencies[release.name] = release.version;
    delete packages['node_modules/' + release.name];
    update();
    await decision('VERSION_UNKNOWN');
    drop('package-lock.json');
    await decision('LOCK_REQUIRED');
  });

  it('flags unsupported package layouts and a missing or unusable lock', async () => {
    config({ node: '22.23.4' });
    packages[''].workspaces = ['apps/*'];
    update();
    await decision('PROJECT_LAYOUT');
    delete packages[''].workspaces;
    packages[''].packageManager = 'pnpm@10';
    update();
    await decision('PROJECT_LAYOUT');
    packages[''].packageManager = 'npm@11';
    packages[''].engines.node = 'not-a-range';
    packages['packages/api'] = {};
    packages['node_modules/link'] = { link: true };
    update();
    await decision('ENGINE_UNKNOWN');
    await decision('PROJECT_LAYOUT');
    drop('package.json');
    drop('package-lock.json');
    await decision('MANIFEST_MISSING');
    put('package-lock.json', { lockfileVersion: 2 });
    await decision('LOCK_REQUIRED');
    put('package-lock.json', { lockfileVersion: 3, packages: {} });
    await decision('LOCK_REQUIRED');
  });

  it('separates new policies from an upgrade, comparing existing SQL before reporting no changes', async () => {
    projectAdd(release.name, '0.16.7');
    update();
    config({ policy: 'verified' });
    await decision('POLICY_DRIFT');
    put('tenancy-setup.sql', 'SELECT 1;');
    await decision('POLICY_DRIFT');
    put('tenancy-setup.sql', (await json('render')).files['tenancy-setup.sql']);
    expect((await decision('INSTALLED_VERSION', 0)).changes).toEqual({ schema: 'no', policies: 'no', backfill: 'no' });
    projectAdd(release.name, '0.17.0');
    update();
    await decision('INSTALLED_VERSION', 0);
    projectAdd(release.name, release.version);
    update();
    await decision('ARTIFACT_UNVERIFIED');
    const releaseIntegrity = 'sha512-' + 'A'.repeat(86) + '==';
    projectAdd(release.name, release.version, { integrity: releaseIntegrity });
    update();
    await decision('ARTIFACT_UNVERIFIED');
    config({ releaseIntegrity: 'sha512-' + 'B'.repeat(86) + '==' });
    await decision('ARTIFACT_UNVERIFIED');
    config({ releaseIntegrity, policy: 'verified', dependencies: 'forbidden', migration: 'forbidden' });
    await decision('INSTALLED_VERSION', 0);
    config({ migration: undefined });
    await decision('MIGRATION_UNKNOWN');
  });

  it('distinguishes explicit shared tables, reviewed backfills and unclassified models', async () => {
    put('schema.prisma', schema + global);
    await decision('OWNERSHIP_UNKNOWN');
    await json('render', undefined, 2);
    config({ sharedModels: ['Country'] });
    expect((await json('render')).files['tenancy-setup.sql']).toContain('Country (shared model)');
    config({ backfillModels: ['Country'] });
    expect((await json()).changes).toEqual({ schema: 'yes', policies: 'yes', backfill: 'yes' });
    await json('render', undefined, 2);
    config({ backfillModels: ['Project'] });
    await decision('OWNERSHIP_UNKNOWN');
    config({ sharedModels: ['Unknown'] });
    await json('render', undefined, 2);
    config({ sharedModels: ['Project', 'Country'] });
    await json('render', undefined, 2);
  });

  it('renders and pins a subset of shared models as read-only in a reviewed plan', async () => {
    put('schema.prisma', schema + global + '\nmodel Currency {\n  id Int @id\n}\n');
    const opts = { sharedModels: ['Country', 'Currency'], readOnlySharedModels: ['Country'], policy: 'verified' };
    config(opts);
    const result = await json('render');
    const sql: string = result.files['tenancy-setup.sql'];
    expect(result.readOnlySharedModels).toEqual(['Country']);
    expect(sql).toContain('GRANT SELECT ON "public"."Country" TO app_user;');
    expect(sql).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON "public"."Currency" TO app_user;');
    expect(result.files['tenancy.module-setup.ts']).toContain('sharedModels: ["Country","Currency"]');
    put('tenancy-setup.sql', sql);
    expect((await json()).changes.policies).toBe('no');
    config({ ...opts, readOnlySharedModels: [] });
    await decision('POLICY_DRIFT');
    put('tenancy-setup.sql', (await json('render')).files['tenancy-setup.sql']);
    config(opts);
    await decision('POLICY_DRIFT');
    for (const list of [['Unknown'], ['Project'], ['Country', 'Country'], 'Country']) {
      config({ ...opts, readOnlySharedModels: list });
      await json('render', undefined, 2);
      await json('plan', undefined, 2);
    }
  });

  it('rejects stale shared-model markers when a table now needs isolation', async () => {
    put('schema.prisma', schema + other.replace('orgId', 'tenant_id'));
    config({ sharedModels: ['Invoice'] });
    put('tenancy-setup.sql', (await json('render')).files['tenancy-setup.sql']);
    config({ policy: 'verified', sharedModels: [] });
    await decision('POLICY_DRIFT');
  });

  it('handles @map, UUID, shared models, mixed field names, and a custom setting in prisma/', async () => {
    const mapped = schema.replace('tenant_id String', 'orgId String @map("tenant_id")');
    mkdirSync(join(dir, 'prisma'));
    put('prisma/schema.prisma', mapped);
    await decision('SCHEMA_UNKNOWN');
    drop('schema.prisma');
    config({ setup: { ...example.setup, dbSettingKey: 'my.org', tenantFormat: 'Custom', customRegex: '^org/[0-9]+$' } });
    const preview = await json('render');
    expect(preview.files['tenancy.module-setup.ts']).toContain('tenantIdField: "orgId"');
    expect(preview.files['tenancy-setup.sql']).toContain('my.org');
    put('prisma/schema.prisma', schema + other);
    await decision('FIELD_MISMATCH');
    await json('render', undefined, 2);
    config({ setup: { ...example.setup, autoInject: false } });
    await decision('TENANT_MODELS', 0);
    await json('render');
    put('prisma/schema.prisma', schema.replace('tenant_id String', 'tenant_id String?'));
    await decision('COLUMN_INVALID');
    await json('render', undefined, 2);
  });

  it('does not silently omit other files in a split Prisma schema', async () => {
    put('billing.prisma', other);
    await decision('SCHEMA_UNKNOWN');
    await json('render', undefined, 2);
    drop('billing.prisma');
    mkdirSync(join(dir, 'prisma', 'models'), { recursive: true });
    put('prisma/models/invoices.prisma', other);
    await decision('SCHEMA_UNKNOWN');
    drop('prisma/models/invoices.prisma');
    symlinkSync(dir, join(dir, 'prisma', 'models', 'link'), 'dir');
    await decision('SCHEMA_UNKNOWN');
  });

  it('does not mistake comments, malformed blocks or the generator for a real datasource', async () => {
    put('schema.prisma', '// provider = "postgresql"\n' + schema.replace('"postgresql"', '"mysql"'));
    await decision('PROVIDER_UNSUPPORTED', 11);
    await json('render', undefined, 2);
    for (const invalid of ['garbage', schema + '/*', schema + '}', schema + schema,
      schema.replace('"postgresql"', 'env("DATABASE_URL")'), schema + 'model Missing {\n']) {
      put('schema.prisma', invalid);
      await decision('SCHEMA_UNKNOWN');
    }
    drop('schema.prisma');
    await decision('SCHEMA_UNKNOWN');
  });

  it('rejects unsupported and duplicate flags, unsafe paths and malformed config', async () => {
    for (const args of [['--config', 'bad'], ['--config', 'missing.json'], ['--config=../outside.json'],
      ['--target', '0.19.0'], ['--project', dir], ['--json'], ['--bad']]) {
      expect((await json('plan', args, 2)).kind).toBe('nestarc.adoption-error');
    }
    for (const bad of [
      { releaseIntegrity: 'invalid' }, { releaseIntegrity: 1 }, { worker: 'yes' }, { node: '24' }, { role: secret }, { unknown: true }, { sharedModels: ['A', 'A'] },
      { schemaVersion: 2 }, { setup: { ...example.setup, autoInject: 1 } },
      { setup: { ...example.setup, tenantFormat: 'Custom' } },
      { setup: { ...example.setup, tenantFormat: 'Custom', customRegex: '(' } },
      { setup: { ...example.setup, tenantFormat: 'Other' } },
    ]) {
      config(bad);
      await json('plan', undefined, 2);
    }
    for (const bad of ['{"schemaVersion":1,"schemaVersion":1}', '{oops' + secret, 'null']) {
      put(name, bad);
      await json('plan', undefined, 2);
    }
    put(name, 'x'.repeat(65537));
    await json('plan', undefined, 2);
    drop(name);
    symlinkSync(join(dir, 'package.json'), join(dir, name));
    await json('plan', undefined, 2);
  });

  it('supports human-readable output and isolates usage errors', async () => {
    const args = ['--project', dir, '--config', name];
    expect((await run(['plan', ...args])).out[0]).toContain('candidate');
    expect((await run(['render', ...args])).out[0]).toContain('Preview only');
    expect((await run(['render', '--help'])).out[0]).toContain('--config');
    expect((await run(['plan', '--project='])).err[0]).toContain('project directory');
    expect((await run(['plan', '--project', join(dir, name)])).status).toBe(2);
    expect((await run(['render'])).status).toBe(2);
    const missing = await run(['plan', '--project', dir]);
    expect(missing.out[0]).toContain('unknown');
  });
});
