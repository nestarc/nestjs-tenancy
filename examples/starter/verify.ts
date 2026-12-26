import assert from 'node:assert/strict';
import {
  TenancyContext, TenancyService, tenancyTransaction, tenancyTransactionCallback,
} from '@nestarc/tenancy';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from './generated/client';
import { Client } from 'pg';
import { TENANT_A, TENANT_B } from './auth';
import { APP_DATABASE_URL } from './database';

// The test owns these two identities. In an application the host authorizes
// the tenant before establishing the context, as the HTTP example does.
async function verifyTransactions() {
  const base = new PrismaClient({ adapter: new PrismaPg({ connectionString: APP_DATABASE_URL }) });
  const context = new TenancyContext();
  const service = new TenancyService(context);
  const names = (tx: Prisma.TransactionClient) =>
    tx.project.findMany({ select: { name: true }, orderBy: { name: 'asc' } });
  try {
    const [alice, bob] = await Promise.all([
      context.run(TENANT_A, () => tenancyTransaction(base, service, names)),
      context.run(TENANT_B, () => base.$transaction(tenancyTransactionCallback(service, names))),
    ]);
    assert.deepEqual(alice, [{ name: 'Alice project' }, { name: 'New project' }]);
    assert.deepEqual(bob, [{ name: 'Bob project' }]);
    const rollback = new Error('Rollback requested');
    await assert.rejects(context.run(TENANT_A, () =>
      tenancyTransaction(base, service, async (tx: Prisma.TransactionClient) => {
        await tx.project.create({
          data: { tenant_id: service.getCurrentTenantOrThrow(), name: 'Discarded' },
        });
        throw rollback;
      }),
    ), (error) => error === rollback);
    const after = await context.run(TENANT_A, () =>
      base.$transaction(tenancyTransactionCallback(service, names)),
    );
    assert.deepEqual(after, alice);
    assert.equal(await base.project.count(), 0);
    console.log('Verified both explicit transaction helpers and rollback.');
  } finally {
    await base.$disconnect();
  }
}

export async function verify(url: string, testWrites: boolean) {
  async function request(user: string, tenant: string, data?: object) {
    const res = await fetch(url, {
      method: data ? 'POST' : 'GET',
      headers: {
        authorization: 'Bearer demo-' + user,
        'x-tenant-id': tenant,
        'content-type': 'application/json',
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(10_000),
    });
    return { status: res.status, body: await res.json() };
  }

  const [alice, bob, denied] = await Promise.all([
    request('alice', TENANT_A), request('bob', TENANT_B), request('alice', TENANT_B),
  ]);
  assert.equal(alice.status, 200);
  assert.deepEqual(alice.body, [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', tenant_id: TENANT_A, name: 'Alice project' }]);
  assert.equal(bob.status, 200);
  assert.deepEqual(bob.body, [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', tenant_id: TENANT_B, name: 'Bob project' }]);
  assert.equal(denied.status, 403);
  console.log('Alice → A   200   Alice project\nBob   → B   200   Bob project\nAlice → B   403   Forbidden');

  if (!testWrites) return;
  assert.equal((await request('unknown', TENANT_A)).status, 401);
  assert.equal((await request('alice', TENANT_B, { name: 'Forbidden' })).status, 403);
  const created = await request('alice', TENANT_A, { name: 'New project', tenant_id: TENANT_B });
  assert.equal(created.status, 201);
  assert.equal(created.body.tenant_id, TENANT_A);
  assert.deepEqual((await request('bob', TENANT_B)).body, bob.body);
  assert.deepEqual((await request('alice', TENANT_A)).body, [...alice.body, created.body]);
  await verifyTransactions();

  // Exercise the database policy independently of the HTTP membership check.
  const client = new Client({ connectionString: APP_DATABASE_URL });
  await client.connect();
  try {
    const read = 'SELECT name FROM projects ORDER BY name';
    assert.deepEqual((await client.query(read)).rows, []);
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_tenant', $1, true)", [TENANT_B]);
    assert.deepEqual((await client.query(read)).rows, [{ name: 'Bob project' }]);
    await assert.rejects(
      client.query('INSERT INTO projects (id, tenant_id, name) VALUES (gen_random_uuid(), $1, $2)', [TENANT_A, 'Forbidden']),
      { code: '42501' },
    );
    await client.query('ROLLBACK');
    assert.deepEqual((await client.query(read)).rows, []);
  } finally {
    await client.end();
  }
  console.log('Verified authentication, scoped writes and PostgreSQL RLS after rollback.');
}
