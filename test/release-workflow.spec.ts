import fs from 'fs';
import path from 'path';
import {
  expectRequiredJob,
  readJobBlock,
  readJobIds,
  readJobMap,
  readNeeds,
  readRunCommands,
  readSteps,
  readTimeout,
  readTopLevelBlock,
} from './__helpers__/workflows';

const releaseWorkflowPath = path.join(
  process.cwd(),
  '.github',
  'workflows',
  'release.yml',
);
const ciWorkflowPath = path.join(
  process.cwd(),
  '.github',
  'workflows',
  'ci.yml',
);
const packageManifestPath = path.join(process.cwd(), 'package.json');
const packageLockPath = path.join(process.cwd(), 'package-lock.json');

const REQUIRED_MATRIX_CARDINALITY = {
  test: 3,
  compat: 6,
  'package-smoke': 1,
  documentation: 1,
  e2e: 1,
  'pgbouncer-e2e': 2,
  'redis-e2e': 1,
} as const;
const REQUIRED_VALIDATION_JOBS = Object.keys(REQUIRED_MATRIX_CARDINALITY);

const JOB_TIMEOUTS = {
  test: 15,
  compat: 20,
  'package-smoke': 15,
  documentation: 15,
  e2e: 15,
  'pgbouncer-e2e': 20,
  'redis-e2e': 10,
} as const;

const GATE_RUN_COMMANDS = {
  test: [
    'npm ci',
    'npm run typecheck',
    'npm run lint',
    'npm run lint:typed',
    'npm run test:cov',
    'npm run build',
  ],
  compat: ['npm ci', 'npm run test:compat -- --lane ${{ matrix.lane }}'],
  'package-smoke': ['npm ci', 'npm run test:package'],
  documentation: [
    'npm ci',
    'npm run test:docs:e2e',
    'npm run test:adoption',
    'npm run starter -- "$RUNNER_TEMP/tenancy-starter"',
    'npm ci --strict-peer-deps',
    'npm test',
  ],
  e2e: [
    'npm ci',
    'npm run test:compat:postgres',
    'npx prisma generate --schema=test/e2e/schema.prisma',
    'npx jest --config test/e2e/jest.e2e.config.ts --runInBand',
  ],
  'pgbouncer-e2e': [
    'npm ci',
    'npm install prisma@${{ matrix.prisma }} @prisma/client@${{ matrix.prisma }} @prisma/adapter-pg@${{ matrix.prisma }} --no-save',
    'npm run test:e2e:pgbouncer',
  ],
  'redis-e2e': [
    'npm ci',
    'npx jest --config test/e2e/redis/jest.redis.config.ts --runInBand',
  ],
} as const;

const GATE_ACTIONS = {
  test: [
    'actions/checkout@v6',
    'actions/setup-node@v6',
    'codecov/codecov-action@v5',
  ],
  compat: ['actions/checkout@v6', 'actions/setup-node@v6'],
  'package-smoke': ['actions/checkout@v6', 'actions/setup-node@v6'],
  documentation: ['actions/checkout@v6', 'actions/setup-node@v6'],
  e2e: ['actions/checkout@v6', 'actions/setup-node@v6'],
  'pgbouncer-e2e': ['actions/checkout@v6', 'actions/setup-node@v6'],
  'redis-e2e': ['actions/checkout@v6', 'actions/setup-node@v6'],
} as const;

const POSTGRES_IMAGE =
  'postgres:16.15-alpine@sha256:cf78e76683b9ca8c5733cbbdce6c9262b45b6767934dd0a95e671f9a0fc20685';

describe('shared validation workflow', () => {
  const ciWorkflow = fs.readFileSync(ciWorkflowPath, 'utf8');
  const releaseWorkflow = fs.readFileSync(releaseWorkflowPath, 'utf8');
  const packageManifest = JSON.parse(
    fs.readFileSync(packageManifestPath, 'utf8'),
  ) as {
    devDependencies: Record<string, string>;
    engines: { node: string };
    scripts: Record<string, string>;
  };
  const packageLock = JSON.parse(fs.readFileSync(packageLockPath, 'utf8')) as {
    packages: Record<
      string,
      { devDependencies?: Record<string, string>; engines?: { node: string }; version?: string }
    >;
  };

  it('excludes unpatched and unsupported runtimes from the installation contract', () => {
    const { satisfies } = require('semver') as {
      satisfies(version: string, range: string): boolean;
    };
    const range = packageManifest.engines.node;
    expect(packageLock.packages[''].engines?.node).toBe(range);
    for (const version of ['20.19.0', '22.23.3', '23.0.0', '24.22.0', '25.0.0', '26.12.1']) {
      expect(satisfies(version, range)).toBe(false);
    }
    for (const version of ['22.23.4', '22.24.0', '24.22.1', '24.23.0']) {
      expect(satisfies(version, range)).toBe(true);
    }
    expect(fs.readFileSync(path.join(process.cwd(), '.npmrc'), 'utf8'))
      .toMatch(/^engine-strict=true$/m);
    const selected = fs.readFileSync(path.join(process.cwd(), '.nvmrc'), 'utf8').trim();
    expect(satisfies(selected, range)).toBe(true);
  });

  it('requires the standalone source, consumer, documentation and database checks', () => {
    expect(readJobIds(ciWorkflow)).toEqual([...REQUIRED_VALIDATION_JOBS]);

    const sourceGates = readJobBlock(ciWorkflow, 'test');
    const sourceVersions = [
      ...sourceGates.matchAll(/^ {10}- node-version: '([^']+)'$/gm),
    ].map((match) => match[1]);
    const sourceLanes = [
      ...sourceGates.matchAll(/^ {12}lane: ([a-z0-9-]+)$/gm),
    ].map((match) => match[1]);

    const compat = readJobBlock(ciWorkflow, 'compat');
    const compatLanes = [
      ...compat.matchAll(/^ {10}- (nest\d+-prisma\d+)$/gm),
    ].map((match) => match[1]);

    const pgbouncer = readJobBlock(ciWorkflow, 'pgbouncer-e2e');
    const prismaVersions =
      pgbouncer
        .match(/^ {8}prisma: \[([^\]]+)\]$/m)?.[1]
        .split(',')
        .map((version) => version.trim().replaceAll("'", '')) ?? [];
    const prismaPackages = [
      'prisma',
      '@prisma/client',
      '@prisma/adapter-pg',
    ];
    const declaredPrismaVersions = prismaPackages.map(
      (packageName) => packageManifest.devDependencies[packageName],
    );
    const lockRootPrismaVersions = prismaPackages.map(
      (packageName) =>
        packageLock.packages[''].devDependencies?.[packageName],
    );
    const resolvedPrismaVersions = prismaPackages.map(
      (packageName) =>
        packageLock.packages[`node_modules/${packageName}`].version,
    );
    const actualCardinality = {
      test: sourceVersions.length,
      compat: compatLanes.length,
      'package-smoke': 1,
      documentation: 1,
      e2e: 1,
      'pgbouncer-e2e': prismaVersions.length,
      'redis-e2e': 1,
    };

    expect(sourceVersions).toEqual(['22.23.4', '22', '24']);
    expect(sourceLanes).toEqual(['minimum', 'current-22', 'current-24']);
    expect(compatLanes).toEqual([
      'nest10-prisma6',
      'nest10-prisma7',
      'nest11-prisma6',
      'nest11-prisma7',
      'nest12-prisma6',
      'nest12-prisma7',
    ]);
    expect(declaredPrismaVersions).toEqual([
      '^7.10.1',
      '^7.10.1',
      '^7.10.1',
    ]);
    expect(lockRootPrismaVersions).toEqual(declaredPrismaVersions);
    expect(resolvedPrismaVersions).toEqual([
      '7.10.1',
      '7.10.1',
      '7.10.1',
    ]);
    expect(prismaVersions).toEqual(['6.19.3', '7.10.1']);
    expect(actualCardinality).toEqual(REQUIRED_MATRIX_CARDINALITY);
    expect(Object.values(actualCardinality).reduce((a, b) => a + b, 0)).toBe(
      15,
    );
    expect(sourceGates).not.toMatch(/^ {8}exclude:/m);
    expect(compat).not.toMatch(/^ {8}(include|exclude):/m);
    expect(pgbouncer).not.toMatch(/^ {8}(include|exclude):/m);
  });

  it('is reusable without publishing duplicate release coverage', () => {
    const triggers = readTopLevelBlock(ciWorkflow, 'on');
    const sourceGates = readJobBlock(ciWorkflow, 'test');

    expect(triggers.trim()).toBe(
      [
        'on:',
        '  workflow_call:',
        '  push:',
        '    branches: [main]',
        '  pull_request:',
        '    branches: [main]',
      ].join('\n'),
    );
    const codecov = readSteps(sourceGates).find(
      (step) => step.uses === 'codecov/codecov-action@v5',
    );

    expect(codecov?.if).toBe(
      "matrix.lane == 'current-22' && github.event_name != 'release'",
    );
  });

  it('sets a bounded timeout on every validation job', () => {
    for (const [jobId, timeout] of Object.entries(JOB_TIMEOUTS)) {
      const job = readJobBlock(ciWorkflow, jobId);

      expect(readTimeout(job)).toBe(timeout);
      expect(readNeeds(job)).toEqual([]);
      expectRequiredJob(job);
    }
  });

  it('cancels only superseded pull request runs', () => {
    const concurrency = readTopLevelBlock(ciWorkflow, 'concurrency');

    expect(concurrency.trim()).toBe(
      [
        'concurrency:',
        '  group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}',
        "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
      ].join('\n'),
    );
  });

  it('keeps validation read-only and limits OIDC to publish', () => {
    const ciPermissions = readTopLevelBlock(ciWorkflow, 'permissions');
    const releasePermissions = readTopLevelBlock(
      releaseWorkflow,
      'permissions',
    );
    const validation = readJobBlock(releaseWorkflow, 'validation');
    const publish = readJobBlock(releaseWorkflow, 'publish');

    expect(ciPermissions.trim()).toBe('permissions:\n  contents: read');
    expect(releasePermissions.trim()).toBe('permissions:\n  contents: read');
    expect(validation).not.toMatch(/^ {4}secrets:/m);
    expect(readJobMap(publish, 'permissions')).toEqual({
      contents: 'read',
      'id-token': 'write',
    });
  });

  it('pins the PostgreSQL service in the standalone database job', () => {
    const postgresImages = [
      ...ciWorkflow.matchAll(/^ {8}image: (postgres:.+)$/gm),
    ].map((match) => match[1]);

    expect(postgresImages).toEqual([POSTGRES_IMAGE]);
  });

  it('keeps every validation gate command required and exact', () => {
    for (const [jobId, commands] of Object.entries(GATE_RUN_COMMANDS)) {
      const job = readJobBlock(ciWorkflow, jobId);
      const steps = readSteps(job);
      const runSteps = steps.filter((step) => step.run !== null);
      const actionSteps = steps.filter((step) => step.uses !== null);

      expect(readRunCommands(job)).toEqual(commands);
      expect(actionSteps.map((step) => step.uses)).toEqual(
        GATE_ACTIONS[jobId as keyof typeof GATE_ACTIONS],
      );
      for (const step of runSteps) {
        expect(step.if).toBeNull();
        expect(step.continueOnError).toBeNull();
      }
      for (const step of actionSteps) {
        const isCodecov = step.uses === 'codecov/codecov-action@v5';
        if (!isCodecov) expect(step.if).toBeNull();
        expect(step.continueOnError).toBeNull();
        if (step.uses === 'actions/checkout@v6') {
          expect(step.block).not.toMatch(/\bref\s*:/);
        }
      }
      expectRequiredJob(job);
    }
  });

  it('keeps typed lint as an explicit repository source gate', () => {
    expect(packageManifest.scripts['lint:typed']).toBe(
      'eslint --config eslint.typed.config.mjs src/ test/',
    );
  });

  it('installs and tests the generated starter outside the source checkout', () => {
    const steps = readSteps(readJobBlock(ciWorkflow, 'documentation'));
    for (const command of ['npm ci --strict-peer-deps', 'npm test']) {
      const step = steps.find((candidate) => candidate.run === command);
      expect(step?.block).toContain('working-directory: ${{ runner.temp }}/tenancy-starter');
    }
  });

  it('preserves the expanded release job and publish dependency graph', () => {
    const releaseJobIds = readJobIds(releaseWorkflow);
    const validation = readJobBlock(releaseWorkflow, 'validation');
    const publish = readJobBlock(releaseWorkflow, 'publish');
    const calledJobs = readJobIds(ciWorkflow);
    const expandedReleaseJobs = releaseJobIds.flatMap((jobId) =>
      jobId === 'validation'
        ? calledJobs
        : [jobId],
    );
    const expandedPublishNeeds = readNeeds(publish).flatMap((jobId) =>
      jobId === 'validation'
        ? calledJobs
        : [jobId],
    );

    expect(releaseJobIds).toEqual(['validation', 'publish']);
    expect(validation).toMatch(
      /^ {4}uses: \.\/\.github\/workflows\/ci\.yml$/m,
    );
    expect(validation).not.toMatch(/^ {4}(runs-on|steps|with|secrets):/m);
    expectRequiredJob(validation);
    expect(readNeeds(publish)).toEqual(['validation']);
    expectRequiredJob(publish);
    expect(readTimeout(publish)).toBe(15);
    expect(expandedReleaseJobs).toEqual([...REQUIRED_VALIDATION_JOBS, 'publish']);
    expect(expandedPublishNeeds).toEqual(REQUIRED_VALIDATION_JOBS);
  });

  it('requires every core result and ignores unrelated failed, skipped or cancelled runs', () => {
    // The checks above forbid job conditions and continue-on-error. Simulate
    // the default success dependency using the graph from the actual files.
    const publish = readJobBlock(releaseWorkflow, 'publish');
    const needs = readNeeds(publish).flatMap((job) =>
      job === 'validation' ? readJobIds(ciWorkflow) : [job],
    );
    const canPublish = (results: Record<string, string | undefined>) =>
      needs.every((job) => results[job] === 'success');
    const passing = Object.fromEntries(REQUIRED_VALIDATION_JOBS.map((job) => [job, 'success']));
    expect(canPublish(passing)).toBe(true);
    for (const result of [undefined, 'failure', 'skipped', 'cancelled', 'in_progress']) {
      expect(canPublish({ ...passing, unrelated: result })).toBe(true);
      for (const job of REQUIRED_VALIDATION_JOBS) {
        expect(canPublish({ ...passing, [job]: result })).toBe(false);
      }
    }
  });

  it('verifies release provenance before npm publish', () => {
    const publish = readJobBlock(releaseWorkflow, 'publish');
    const publishSteps = readSteps(publish);
    const verificationIndex = publish.indexOf('node scripts/verify-release.js');
    const publishIndex = publish.indexOf('npm publish --access public');

    expect(readTopLevelBlock(releaseWorkflow, 'on').trim()).toBe(
      ['on:', '  release:', '    types: [published]'].join('\n'),
    );
    expect(readRunCommands(publish)).toEqual([
      'node scripts/verify-release.js',
      'npm ci',
      'npm run build',
      'npm publish --access public',
    ]);
    expect(publishSteps.flatMap((step) => step.uses ?? [])).toEqual([
      'actions/checkout@v6',
      'actions/setup-node@v6',
    ]);
    for (const step of publishSteps) {
      expect(step.if).toBeNull();
      expect(step.continueOnError).toBeNull();
    }
    const checkout = publishSteps.find(
      (step) => step.uses === 'actions/checkout@v6',
    );
    expect(checkout?.block.match(/\bref\s*:\s*(.+)$/m)?.[1]).toBe(
      '${{ github.sha }}',
    );
    expect(publish).toContain('ref: ${{ github.sha }}');
    expect(publish).toContain('fetch-depth: 0');
    expect(publish).toContain(
      'RELEASE_TAG: ${{ github.event.release.tag_name }}',
    );
    expect(publish).toContain('RELEASE_COMMIT: ${{ github.sha }}');
    expect(publish).toContain(
      'RELEASE_TARGET: ${{ github.event.release.target_commitish }}',
    );
    expect(publish).toContain('RELEASE_REF: ${{ github.ref }}');
    expect(verificationIndex).toBeGreaterThan(-1);
    expect(publishIndex).toBeGreaterThan(verificationIndex);
  });
});
