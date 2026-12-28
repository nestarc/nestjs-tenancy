import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../src/cli';
import { doctorBatchErrorResult, doctorHelp, parseDoctorArgs } from '../../src/cli/doctor';
import { prismaInventory } from '../../src/cli/doctor-prisma';

const env = { DATABASE_URL: 'postgresql://app_user:secret@localhost/dummy' };
const flags = ['--from-prisma', '--role=app_user', '--json'];
const defaults = { role: 'app_user' };
const schema = `
datasource db {
  provider = "postgresql"
}
model Order {
  id Int @id
  owner String @map("tenant_id")
  @@map("orders")
}
model Invoice {
  key String @id
  tenant_id String @db.Uuid
  @@schema("billing")
  @@map("invoices")
}
model Country {
  code String @id
  @@map("countries")
}
`;

describe('standalone doctor inventory', () => {
  let root: string;
  const write = (body = schema) => writeFileSync(join(root, 'schema.prisma'), body);
  const inventory = (sharedModels = ['Country']) => prismaInventory({ defaults, sharedModels }, root);

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'standalone-doctor-'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('maps only scoped models, in source order, without requiring a Prisma installation or app configuration', () => {
    write();
    expect(inventory()).toEqual({
      schemaVersion: 1, defaults, tables: [{ table: 'public.orders' }, { table: 'billing.invoices' }],
    });
  });

  it('resolves a nested schema and an explicit physical column', () => {
    mkdirSync(join(root, 'prisma'));
    writeFileSync(join(root, 'prisma/schema.prisma'), schema.replaceAll('tenant_id', 'account_id'));
    expect(prismaInventory({
      defaults: { ...defaults, tenantColumn: 'account_id' }, sharedModels: ['Country'],
    }, root)).toMatchObject({ tables: [{ table: 'public.orders' }, { table: 'billing.invoices' }] });
  });

  it('accepts a project without any shared models', () => {
    write(schema.split('model Country')[0]);
    expect(inventory([])).toMatchObject({ tables: [{ table: 'public.orders' }, { table: 'billing.invoices' }] });
  });

  it('does not assume that unclassified models are shared', () => {
    write();
    expect(inventory([])).toContain('--shared-models');
    expect(inventory(['Country', 'Typo'])).toContain('Unknown Prisma model');
    expect(inventory(['Country', 'Order'])).toContain('maps the tenant column');
    write(schema.split('model Order')[0] + schema.slice(schema.indexOf('model Country')));
    expect(inventory()).toContain('No tenant-scoped');
  });

  it.each([
    ['provider', schema.replace('postgresql', 'mysql'), 'PostgreSQL'],
    ['incomplete schema', schema.trim().slice(0, -1), '--manifest'],
    ['unreadable mapping', schema.replace('tenant_id String', 'tenant_id Int'), 'required text'],
    ['nullable column', schema.replace('owner String', 'owner String?'), 'required text'],
    ['duplicate table', schema.replace('billing', 'public').replace('invoices', 'orders'), 'distinct'],
    ['view outside supported subset', schema.replace('model Country', 'view Country'), '--manifest'],
  ])('fails preflight for %s', (_case, body, reason) => {
    write(body);
    expect(inventory()).toContain(reason);
  });

  it('rejects ambiguous, split and symbolic schemas', () => {
    write();
    mkdirSync(join(root, 'prisma'));
    writeFileSync(join(root, 'prisma/more.prisma'), schema);
    expect(inventory()).toContain('Multiple Prisma files');
    writeFileSync(join(root, 'prisma/schema.prisma'), schema);
    expect(inventory()).toContain('Expected one');
    rmSync(join(root, 'schema.prisma'));
    symlinkSync(join(root, 'prisma/schema.prisma'), join(root, 'schema.prisma'));
    expect(inventory()).toContain('Symlinked');
    expect(prismaInventory({ defaults, sharedModels: [] }, join(root, 'absent'))).toContain('Could not read');
  });

  it('uses the same batch runner and forwards only explicit overrides', async () => {
    write();
    jest.spyOn(process, 'cwd').mockReturnValue(root);
    const runDoctorBatch = jest.fn().mockResolvedValue(doctorBatchErrorResult('TIMEOUT', 'stopped'));
    const log = jest.fn();
    const status = await runCli(['doctor', ...flags, '--shared-models=Country', '--active', '--tenant-a=A',
      '--tenant-b=B', '--db-setting-key=app.org', '--timeout-ms=18000', '--concurrency=2'],
    env, { log, error: jest.fn() }, { runDoctorBatch });
    expect(runDoctorBatch).toHaveBeenCalledWith({
      url: env.DATABASE_URL, concurrency: 2, active: true, timeoutMs: 18000,
      manifest: {
        schemaVersion: 1, defaults: { role: 'app_user', tenantA: 'A', tenantB: 'B', dbSettingKey: 'app.org' },
        tables: [{ table: 'public.orders' }, { table: 'billing.invoices' }],
      },
    });
    expect(status).toBe(2);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('TIMEOUT'));
  });

  it('emits one safe error without a connection or loading project code', async () => {
    write(schema.replace('tenant_id String', 'tenant_id SecretValue'));
    writeFileSync(join(root, 'prisma.config.ts'), 'throw Error("config ran");');
    jest.spyOn(process, 'cwd').mockReturnValue(root);
    const runDoctorBatch = jest.fn();
    const out: string[] = [];
    const error = jest.fn();
    expect(await runCli(['doctor', ...flags], env, { log: x => out.push(x), error }, { runDoctorBatch })).toBe(2);
    expect(runDoctorBatch).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0])).toMatchObject({ exitCode: 2, error: { code: 'INVALID_MANIFEST' } });
    expect(out[0]).not.toContain(root);
    expect(out[0]).not.toMatch(/secret|localhost|config ran|postgresql:\/\//i);
  });

  it.each([
    ['--from-prisma'], ['--manifest=file'], ['--table=public.orders'], ['--active'],
    ['--tenant-a=alpha'], ['--active', '--tenant-a=A', '--tenant-b=A'], ['--concurrency=17'],
    ['--timeout-ms=0'], ['--shared-models=Country,Country'], ['--shared-models=Country,'],
  ])('rejects invalid Prisma mode option %s', (...args) => {
    expect(parseDoctorArgs([...flags, ...args], env)).toMatchObject({ kind: 'error', json: true });
  });

  it('keeps shared exclusions specific to Prisma mode and requires the role', () => {
    expect(parseDoctorArgs(['--table=public.orders', '--role=app_user', '--shared-models=Country'], env).kind).toBe('error');
    expect(parseDoctorArgs(['--manifest=file', '--shared-models=Country'], env).kind).toBe('error');
    expect(parseDoctorArgs(['--from-prisma'], env).kind).toBe('error');
    expect(parseDoctorArgs(flags, env)).toMatchObject({
      kind: 'prisma-options', options: { active: false, sharedModels: [], defaults, concurrency: 4, timeoutMs: 60000 },
    });
    expect(doctorHelp()).toContain('--from-prisma --shared-models=Country');
  });
});
