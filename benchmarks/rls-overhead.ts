/** Matched manual and extension RLS queries. See benchmarks/README.md for setup. */
import { deepStrictEqual } from 'node:assert';
import { execFileSync } from 'child_process';
import { Client } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { TenancyContext } from '../src/services/tenancy-context';
import { TenancyService } from '../src/services/tenancy.service';
import { createPrismaTenancyExtension } from '../src/prisma/prisma-tenancy.extension';
import { DEFAULT_DB_SETTING_KEY } from '../src/tenancy.constants';
import { analyze, BenchResult, BenchmarkSample, parseOptions, snapshotSources, writeReport } from './report';

import { benchmarkDatabaseUrls } from './database';

const TENANT_1 = '11111111-1111-1111-1111-111111111111';
const TENANT_2 = '22222222-2222-2222-2222-222222222222';
const TENANT_3 = '33333333-3333-3333-3333-333333333333';
const ROOT = path.join(__dirname, '..');

interface UserRow {
  id: number;
  tenant_id: string;
}

interface PrismaUserDelegate {
  findMany(args?: Record<string, unknown>): Promise<UserRow[]>;
  findUnique(args: Record<string, unknown>): Promise<UserRow | null>;
}

interface PrismaClientLike {
  user: PrismaUserDelegate;
  $connect(): Promise<void>;
  $disconnect(): Promise<void>;
  $queryRaw<T>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  $executeRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
  $transaction<T extends readonly unknown[]>(queries: T): Promise<unknown[]>;
  $extends(extension: unknown): PrismaClientLike;
}

interface PrismaClientConstructor {
  new(options: { adapter: unknown }): PrismaClientLike;
}

function createClient(
  PrismaClient: PrismaClientConstructor,
  connectionString: string,
): PrismaClientLike {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });
}

interface Scenario {
  id: string;
  label: string;
  task: () => Promise<unknown>;
  expectedRows: number;
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function inferRowCount(result: unknown): number {
  if (Array.isArray(result)) return result.length;
  return result == null ? 0 : 1;
}

function formatSigned(value: number, digits = 3): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`;
}

function formatDelta(deltaMs: number, baselineMs: number): string {
  const pct = baselineMs === 0 ? 'n/a' : `${formatSigned((deltaMs / baselineMs) * 100, 1)}%`;
  return `${formatSigned(deltaMs)}ms (${pct})`;
}

async function runGroup(
  scenarios: Scenario[],
  warmup: number,
  iterations: number,
): Promise<BenchResult[]> {
  const entries = scenarios.map((scenario) => ({ ...scenario, samples: [] as BenchmarkSample[] }));
  const reverse = [...entries].reverse();
  for (const phase of ['warmup', 'measurement'] as const) {
    const rounds = phase === 'warmup' ? warmup : iterations;
    console.log(`${phase}: ${scenarios.map((s) => s.id).join('/')} (${rounds} iterations each)`);
    for (let i = 0; i < rounds; i++) {
      for (const scenario of i % 2 === 0 ? entries : reverse) {
        const start = performance.now();
        const result = await scenario.task();
        const durationMs = performance.now() - start;
        const rowCount = inferRowCount(result);
        if (rowCount !== scenario.expectedRows) {
          throw new Error(`Scenario ${scenario.id} returned ${rowCount} rows, expected ${scenario.expectedRows}`);
        }
        if (phase === 'measurement') scenario.samples.push({ durationMs, rowCount });
      }
    }
  }
  return entries.map(({ id, label, samples }) => analyze(id, label, samples));
}

async function seedBenchmarkRows(adminClient: Client): Promise<void> {
  console.log('Seeding 1000 additional rows...');
  await adminClient.query('BEGIN');
  try {
    for (let i = 0; i < 200; i++) {
      await adminClient.query(
        `INSERT INTO users (tenant_id, name, email) VALUES
         ($1, $2, $3), ($1, $4, $5),
         ($6, $7, $8), ($6, $9, $10),
         ($11, $12, $13)`,
        [
          TENANT_1, `user_${i}_a`, `a${i}@t1.com`,
          `user_${i}_b`, `b${i}@t1.com`,
          TENANT_2, `user_${i}_c`, `c${i}@t2.com`,
          `user_${i}_d`, `d${i}@t2.com`,
          TENANT_3, `user_${i}_e`, `e${i}@t3.com`,
        ],
      );
    }
    await adminClient.query('COMMIT');
  } catch (err) {
    await adminClient.query('ROLLBACK');
    throw err;
  }
}

function packageVersion(name: string): string | null {
  try {
    return (require(`${name}/package.json`) as { version: string }).version;
  } catch {
    // Some packages export their entry point but not package.json.
    try {
      let directory = path.dirname(require.resolve(name));
      for (;;) {
        const metadataPath = path.join(directory, 'package.json');
        if (fs.existsSync(metadataPath)) {
          const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as { name: string; version: string };
          if (metadata.name === name) return metadata.version;
        }
        const parent = path.dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }
    } catch {
      // Keep unavailable metadata explicit rather than guessing from a range.
    }
    return null;
  }
}

async function readEnvironment(adminClient: Client) {
  const postgres = await adminClient.query('SHOW server_version');
  return {
    node: process.version,
    platform: process.platform,
    architecture: process.arch,
    osRelease: os.release(),
    cpuModel: os.cpus()[0]?.model ?? null,
    cpuCount: os.cpus().length,
    postgres: (postgres.rows[0]?.server_version as string | undefined) ?? null,
    prismaClient: packageVersion('@prisma/client'),
    prismaCli: packageVersion('prisma'),
    prismaAdapterPg: packageVersion('@prisma/adapter-pg'),
    tenancyPackage: (JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { version: string }).version,
  };
}

async function withManualRls<T>(prisma: PrismaClientLike, service: TenancyService, query: Promise<T>): Promise<T> {
  const tenantId = service.getCurrentTenant();
  if (!tenantId) throw new Error('Missing tenant in manual RLS scenario');
  const [, result] = await prisma.$transaction([
    prisma.$executeRaw`SELECT set_config(${DEFAULT_DB_SETTING_KEY}, ${tenantId}, TRUE)`,
    query,
  ]);
  return result as T;
}

function compare(baseline: BenchResult, compared: BenchResult) {
  const avgDeltaMs = compared.avgMs - baseline.avgMs;
  return {
    baselineScenario: baseline.id,
    comparedScenario: compared.id,
    avgDeltaMs,
    avgDeltaPercent: baseline.avgMs === 0 ? null : (avgDeltaMs / baseline.avgMs) * 100,
    p95DeltaMs: compared.p95Ms - baseline.p95Ms,
  };
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (options.help) {
    console.log(`Usage: npm run bench -- --allow-fixture-reset [--output FILE] [--warmup 50] [--iterations 500]

Use a disposable database only. The fixture resets users, force_owner_users,
and countries, and grants permissions to app_user. DATABASE_URL selects the
admin connection; APP_DATABASE_URL selects the application connection.
BENCH_OUTPUT and BENCH_ALLOW_FIXTURE_RESET=1 are environment alternatives.
Output files are created exclusively; an existing file is never overwritten.`);
    return;
  }
  if (!options.allowFixtureReset) {
    throw new Error('Fixture reset requires --allow-fixture-reset (or BENCH_ALLOW_FIXTURE_RESET=1). Use a disposable database; setup replaces users, force_owner_users, and countries. See benchmarks/README.md.');
  }
  if (options.output && fs.existsSync(path.resolve(options.output))) {
    throw new Error('The benchmark output file already exists. Choose a new --output path.');
  }

  console.log('=== @nestarc/tenancy Benchmark ===\n');
  const { adminUrl, appUrl } = benchmarkDatabaseUrls();
  const sourceBefore = snapshotSources(ROOT);
  const adminClient = new Client({ connectionString: adminUrl });
  const prismaClients: PrismaClientLike[] = [];
  try {
    console.log('Setting up disposable database fixtures...');
    await adminClient.connect();
    const setupSql = fs.readFileSync(path.join(ROOT, 'test', 'e2e', 'setup.sql'), 'utf8');
    await adminClient.query(setupSql);
    await seedBenchmarkRows(adminClient);

    await adminClient.query('ANALYZE public.users');
    const truth = await adminClient.query<{ id: number }>(
      'SELECT id FROM public.users WHERE tenant_id = $1 ORDER BY id', [TENANT_1],
    );
    const expectedIds = truth.rows.map((row) => row.id);
    if (expectedIds.length !== 402) throw new Error(`Expected 402 tenant rows, received ${expectedIds.length}`);
    const pointId = expectedIds[Math.floor(expectedIds.length / 2)];
    const countResult = await adminClient.query('SELECT count(*) FROM users');
    const totalRows = Number(countResult.rows[0].count);
    if (totalRows !== 1005) throw new Error(`Expected 1005 fixture rows, received ${totalRows}`);
    const environment = await readEnvironment(adminClient);
    console.log(`Total rows: ${totalRows}\n`);
    console.log('Environment:');
    console.log(`  Node: ${environment.node}`);
    console.log(`  Platform: ${environment.platform} ${environment.architecture}`);
    console.log(`  CPU: ${environment.cpuModel ?? 'unknown'}`);
    console.log(`  PostgreSQL: ${environment.postgres ?? 'unknown'}`);
    console.log(`  Prisma Client: ${environment.prismaClient ?? 'unknown'}`);
    console.log(`  Warmup: ${options.warmup} | Iterations: ${options.iterations}\n`);

    console.log('Generating Prisma client...');
    const schemaPath = path.join(ROOT, 'test', 'e2e', 'schema.prisma');
    execFileSync('npx', ['prisma', 'generate', `--schema=${schemaPath}`], {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: appUrl },
      stdio: 'inherit',
    });

    const generatedPath = path.join(ROOT, 'test', 'e2e', 'generated', 'client');
    const { PrismaClient } = require(generatedPath) as { PrismaClient: PrismaClientConstructor };
    const prismaAdmin = createClient(PrismaClient, adminUrl);
    prismaClients.push(prismaAdmin);
    await prismaAdmin.$connect();
    const context = new TenancyContext();
    const service = new TenancyService(context);
    const prismaBase = createClient(PrismaClient, appUrl);
    prismaClients.push(prismaBase);
    const prismaWithExt = prismaBase.$extends(createPrismaTenancyExtension(service));
    await prismaBase.$connect();
    const [role] = await prismaBase.$queryRaw<Array<{ name: string; active: boolean }>>`
      SELECT current_user::text AS name, row_security_active('public.users') AS active
    `;
    if (role?.name !== 'app_user' || !role.active) throw new Error('Expected active users RLS for app_user');

    const pointArgs = { where: { id: pointId } };
    const manualList = () => withManualRls(prismaBase, service, prismaBase.user.findMany());
    const extensionList = () => prismaWithExt.user.findMany();
    const manualPoint = () => withManualRls(prismaBase, service, prismaBase.user.findUnique(pointArgs));
    const extensionPoint = () => prismaWithExt.user.findUnique(pointArgs);
    const run = (scenarios: Scenario[]) => runGroup(scenarios, options.warmup, options.iterations);
    const measuredAt = new Date().toISOString();

    const results = await context.run(TENANT_1, async () => {
      for (const task of [manualList, extensionList]) {
        const rows = await task();
        if (rows.some((row) => row.tenant_id !== TENANT_1)) throw new Error('List query returned another tenant');
        deepStrictEqual(rows.map((row) => row.id).sort((a, b) => a - b), expectedIds);
      }
      for (const task of [manualPoint, extensionPoint]) {
        const row = await task();
        if (row?.id !== pointId || row.tenant_id !== TENANT_1) throw new Error('Point lookup returned the wrong user');
      }

      const adminAll = await run([{
        id: 'A', label: 'A) Admin direct findMany (all rows)', expectedRows: totalRows,
        task: () => prismaAdmin.user.findMany(),
      }]);
      const adminTenant = await run([{
        id: 'B', label: 'B) Admin tenant-filtered findMany', expectedRows: expectedIds.length,
        task: () => prismaAdmin.user.findMany({ where: { tenant_id: TENANT_1 } }),
      }]);
      const list = await run([
        { id: 'C', label: 'C) app_user manual RLS findMany', expectedRows: expectedIds.length, task: manualList },
        { id: 'D', label: 'D) app_user extension findMany', expectedRows: expectedIds.length, task: extensionList },
      ]);
      const point = await run([
        { id: 'E', label: 'E) app_user manual RLS findUnique', expectedRows: 1, task: manualPoint },
        { id: 'F', label: 'F) app_user extension findUnique', expectedRows: 1, task: extensionPoint },
      ]);
      return [...adminAll, ...adminTenant, ...list, ...point];
    });
    const finishedAt = new Date().toISOString();
    const sourceAfter = snapshotSources(ROOT);
    const sourcesChangedDuringRun = JSON.stringify(sourceBefore.sha256) !== JSON.stringify(sourceAfter.sha256)
      || sourceBefore.gitCommit !== sourceAfter.gitCommit;
    const [, adminTenantFilter, manualRls, extensionRls, manualPointRls, extensionPointRls] = results;
    const listComparison = compare(manualRls, extensionRls);
    const pointComparison = compare(manualPointRls, extensionPointRls);
    const adminComparison = compare(adminTenantFilter, manualRls);
    const report = {
      schemaVersion: 2,
      benchmark: '@nestarc/tenancy RLS extension overhead',
      measuredAt,
      finishedAt,
      source: { before: sourceBefore, after: sourceAfter, sourcesChangedDuringRun },
      environment,
      parameters: {
        warmupPerScenario: options.warmup,
        iterationsPerScenario: options.iterations,
        concurrency: 1,
        scenarioGroups: [['A'], ['B'], ['C', 'D'], ['E', 'F']],
        orderWithinGroup: 'Each phase starts in the listed order and reverses it every other round. Odd rounds give the first scenario one more first position.',
        pointLookupId: pointId,
        fixtureRows: totalRows,
        tenantRows: expectedIds.length,
        tenantCount: 3,
        dbSettingKey: DEFAULT_DB_SETTING_KEY,
        extensionOptions: 'defaults',
        durationUnit: 'milliseconds',
        percentileMethod: 'nearest-rank',
        timingScope: 'Awaited Prisma calls include network and row materialization. Matched paths share an established tenant context, tenant lookup, pool and RLS batch transaction. Context creation, fixture verification and row-count checks are outside the timer.',
      },
      scenarios: results,
      comparisons: {
        extensionVsManualRls: listComparison,
        extensionVsManualPointRls: pointComparison,
        manualRlsVsAdminTenantFilter: adminComparison,
      },
    };

    console.log('\n' + '='.repeat(78));
    console.log('RESULTS');
    console.log('='.repeat(78));
    for (const result of results) {
      console.log(`\n${result.label}`);
      console.log(`  Iterations: ${result.iterations} | Rows: ${result.rowCount}`);
      console.log(`  Avg: ${roundMs(result.avgMs)}ms | P50: ${roundMs(result.p50Ms)}ms | P95: ${roundMs(result.p95Ms)}ms | P99: ${roundMs(result.p99Ms)}ms`);
      console.log(`  Min: ${roundMs(result.minMs)}ms | Max: ${roundMs(result.maxMs)}ms`);
    }
    console.log('\n' + '-'.repeat(78));
    console.log(`List extension vs manual RLS (avg): ${formatDelta(listComparison.avgDeltaMs, manualRls.avgMs)}`);
    console.log(`Point extension vs manual RLS (avg): ${formatDelta(pointComparison.avgDeltaMs, manualPointRls.avgMs)}`);
    console.log(`Manual RLS vs admin tenant-filtered list (avg): ${formatDelta(adminComparison.avgDeltaMs, adminTenantFilter.avgMs)}`);
    if (sourcesChangedDuringRun) console.log('Source files changed during this run; rerun with stable sources before using these numbers.');
    console.log('-'.repeat(78));
    if (options.output) {
      writeReport(options.output, report);
      console.log(`\nJSON result: ${path.resolve(options.output)}`);
    } else {
      console.log('\nNo JSON saved. Use --output FILE (or BENCH_OUTPUT) to retain raw samples and provenance.');
    }
  } finally {
    await Promise.allSettled(prismaClients.map((client) => client.$disconnect()));
    // The disposable database owns the fixtures and role; drop it after use.
    await adminClient.end();
  }
  console.log('\nDone.');
}

main().catch((error: unknown) => {
  // Connection errors can include supplied connection strings; omit their details.
  const message = error instanceof Error ? error.message : 'Unknown benchmark failure';
  console.error(message.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[redacted database URL]'));
  process.exitCode = 1;
});
