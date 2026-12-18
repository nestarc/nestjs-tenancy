import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from './generated/client';
import {
  TenancyContext,
  TenancyModule,
  TenancyService,
  tenancyTransactionCallback,
} from '@nestarc/tenancy';

// Keep both transactions open until they have independently acquired a connection.
function rendezvous() {
  let arrived = 0;
  let ready: () => void;
  const both = new Promise<void>((resolve) => { ready = resolve; });
  return async () => {
    if (++arrived === 2) ready();
    await Promise.race([
      both,
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('Expected two concurrent transactions')), 4000).unref();
      }),
    ]);
  };
}

async function exercise(prisma: PrismaClient, role: string, readCounts: () => Promise<number[]>) {
  const app = await Test.createTestingModule({
    imports: [TenancyModule.forRoot({ tenantExtractor: 'x-tenant-id' })],
  }).compile();
  try {
    await app.init();
    const context = app.get(TenancyContext);
    const service = app.get(TenancyService);
    const permissions = await prisma.$queryRaw`
      SELECT rolname, rolsuper, rolbypassrls, relrowsecurity, relforcerowsecurity,
             relowner = r.oid AS owner
      FROM pg_roles r, pg_class c
      WHERE r.rolname = current_user AND c.oid = 'worker_tasks'::regclass
    `;
    assert.deepEqual(permissions, [{
      rolname: role, rolsuper: false, rolbypassrls: false,
      relrowsecurity: true, relforcerowsecurity: true, owner: false,
    }]);

    // Only the host sets the authenticated context. The task is a separate assertion.
    const meet = rendezvous();
    let writesStarted = 0;
    async function runTask(taskTenant: string | null, mode: 'commit' | 'rollback' | 'conflict' = 'commit') {
      const tenant = service.getCurrentTenant();
      if (!tenant || service.isTenantBypassed() || tenant !== taskTenant) {
        throw new Error('Unauthorized worker context');
      }
      return prisma.$transaction(async (tx) => {
        if (mode === 'conflict') {
          await tx.$executeRaw`SELECT set_config('app.current_tenant', 'other', TRUE)`;
        }
        return tenancyTransactionCallback(service, async (bound: Prisma.TransactionClient) => {
          assert.equal(bound, tx);
          if (mode === 'commit') await meet();
          assert.equal(service.getCurrentTenant(), tenant);
          assert.deepEqual(await bound.task.findMany(), [{ tenantId: tenant, writes: 0 }]);
          writesStarted++;
          const result = await bound.task.updateMany({ data: { writes: { increment: 1 } } });
          assert.equal(result.count, 1);
          if (mode === 'rollback') throw new Error('Rollback requested');
          assert.deepEqual(await bound.task.findMany(), [{ tenantId: tenant, writes: 1 }]);
        })(tx);
      }, { timeout: 10000 });
    }

    assert.equal(await prisma.task.count(), 0);
    assert.equal((await prisma.task.updateMany({ data: { writes: 9 } })).count, 0);
    await assert.rejects(runTask('a'), /Unauthorized worker/);
    await assert.rejects(context.run('a', () => runTask(null)), /Unauthorized worker/);
    await assert.rejects(context.run('a', () => runTask('b')), /Unauthorized worker/);
    await assert.rejects(context.run('a', () => service.withoutTenant(() => runTask('a'))), /Unauthorized worker/);
    await assert.rejects(context.run('a', () => runTask('a', 'conflict')), /already bound to another tenant/);
    assert.equal(writesStarted, 0);
    assert.deepEqual(await readCounts(), [0, 0]);
    await assert.rejects(context.run('a', () => runTask('a', 'rollback')), /Rollback requested/);
    assert.equal(writesStarted, 1);
    assert.deepEqual(await readCounts(), [0, 0]);

    await Promise.all(['a', 'b'].map((tenant) => context.run(tenant, () => runTask(tenant))));
    assert.deepEqual(await readCounts(), [1, 1]);
    assert.equal(service.getCurrentTenant(), null);
    assert.equal(service.isTenantBypassed(), false);
    const reuse = rendezvous();
    await Promise.all([1, 2].map(() => prisma.$transaction(async (tx) => {
      await reuse();
      assert.equal(await tx.task.count(), 0);
    })));
  } finally {
    await app.close();
  }
}

async function main() {
  const url = new URL(process.env.TENANCY_TEST_DATABASE_URL ?? '');
  assert.ok(['postgresql:', 'postgres:'].includes(url.protocol));
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.equal(url.pathname, '/tenancy_test');
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  const admin = new Pool({ connectionString: url.href, max: 1 });
  const schema = 'tenancy_test_' + randomBytes(10).toString('hex');
  const role = schema + '_worker';
  const password = randomBytes(24).toString('hex');
  const table = `${schema}.worker_tasks`;
  try {
    // A single PostgreSQL simple query creates the entire disposable fixture atomically.
    await admin.query(`
      CREATE SCHEMA ${schema};
      CREATE ROLE ${role} LOGIN PASSWORD '${password}' NOINHERIT NOSUPERUSER NOBYPASSRLS;
      CREATE TABLE ${table} (tenant_id text PRIMARY KEY, writes int NOT NULL);
      INSERT INTO ${table} VALUES ('a', 0), ('b', 0);
      ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;
      ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;
      CREATE POLICY isolation ON ${table}
        USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), ''))
        WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), ''));
      GRANT USAGE ON SCHEMA ${schema} TO ${role};
      GRANT SELECT, UPDATE (writes) ON ${table} TO ${role};
    `);
    try {
      url.username = role;
      url.password = password;
      const adapter = new PrismaPg({
        connectionString: url.href,
        options: `-c search_path=${schema}`,
        max: 2,
      }, { schema });
      const prisma = new PrismaClient({ adapter });
      try {
        await exercise(prisma, role, async () => {
          const result = await admin.query<{ writes: number }>(`SELECT writes FROM ${table} ORDER BY tenant_id`);
          return result.rows.map((row) => row.writes);
        });
      } finally {
        await prisma.$disconnect();
      }
    } finally {
      await admin.query(`DROP SCHEMA ${schema} CASCADE; DROP ROLE ${role}`);
    }
  } finally {
    await admin.end();
  }
  console.log('Concurrent worker isolation, rejection, rollback and pooled reuse passed');
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
