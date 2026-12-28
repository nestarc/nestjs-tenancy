#!/usr/bin/env node
/**
 * Packs the built package and verifies its public runtime, declaration, and CLI
 * shape from isolated consumer projects.
 */
const { execFileSync, spawnSync } = require('child_process');
const { createHash } = require('node:crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ts = require('typescript');

const FIXTURE_DIRECTORY = path.join('test', 'package-consumer', 'fixture');
const INSTALL_ARGS = [
  'install',
  '--strict-peer-deps',
  '--omit=optional',
  '--no-audit',
  '--no-fund',
];
const COMMON_DEPENDENCIES = {
  '@nestjs/common': '11.2.1',
  '@nestjs/core': '11.2.1',
  '@prisma/client': '7.10.1',
  'reflect-metadata': '0.2.2',
  rxjs: '7.8.2',
};
const COMMON_DEV_DEPENDENCIES = {
  '@types/node': '22.20.1',
  typescript: '5.9.3',
};

const PACKAGE_CONSUMER_PROFILES = [
  {
    id: 'public-shape',
    fixture: 'public-shape.ts',
    dependencies: {
      ...COMMON_DEPENDENCIES,
      '@opentelemetry/api': '1.9.1',
      '@nestjs/cache-manager': '3.1.3',
      'cache-manager': '7.2.8',
      cacheable: '2.5.0',
      keyv: '5.6.0',
    },
    verifyOptionalPeersAbsent: false,
  },
  {
    id: 'root-without-cache',
    fixture: 'root-without-cache.ts',
    dependencies: { ...COMMON_DEPENDENCIES },
    verifyOptionalPeersAbsent: true,
  },
];

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    stdio: 'inherit',
    ...options,
  });
}

// Reuse one candidate across the package, peer matrix and PostgreSQL checks.
function readTarballOption(args) {
  const index = args.indexOf('--tarball');
  if (index === -1) return { args };
  const file = args[index + 1];
  if (!file?.endsWith('.tgz') || args.lastIndexOf('--tarball') !== index) {
    throw new Error('Expected one --tarball <path.tgz>');
  }
  const tarballPath = path.resolve(file);
  if (!fs.statSync(tarballPath).isFile()) throw new Error('Expected a tarball file');
  return { tarballPath, args: [...args.slice(0, index), ...args.slice(index + 2)] };
}

function packPackage(workspaceDirectory, temporaryDirectory) {
  const output = execFileSync(
    'npm',
    [
      'pack',
      '--ignore-scripts',
      '--json',
      '--pack-destination',
      temporaryDirectory,
    ],
    {
      cwd: workspaceDirectory,
      encoding: 'utf8',
      env: {
        ...process.env,
        npm_config_cache: path.join(temporaryDirectory, 'npm-cache'),
      },
    },
  );
  const result = JSON.parse(output);
  const packResult = result[0];
  if (!packResult?.filename) {
    throw new Error('npm pack did not return a tenancy tarball filename');
  }

  console.log(
    `[package-consumer] packed ${packResult.filename} ` +
      `(${packResult.entryCount} entries, ${packResult.size} bytes)`,
  );
  return path.join(temporaryDirectory, packResult.filename);
}

function createConsumerManifest(baseManifest, profile, tarballPath) {
  return {
    ...baseManifest,
    dependencies: {
      '@nestarc/tenancy': `file:${path.resolve(tarballPath)}`,
      ...profile.dependencies,
    },
    devDependencies: { ...COMMON_DEV_DEPENDENCIES },
  };
}

function packageManifestPath(consumerDirectory, packageName) {
  return path.join(
    consumerDirectory,
    'node_modules',
    ...packageName.split('/'),
    'package.json',
  );
}

function strictInstallEnvironment(temporaryDirectory) {
  const env = { ...process.env };
  delete env.NPM_CONFIG_FORCE;
  delete env.NPM_CONFIG_LEGACY_PEER_DEPS;
  delete env.npm_config_force;
  delete env.npm_config_legacy_peer_deps;

  return {
    ...env,
    npm_config_cache: path.join(temporaryDirectory, 'npm-cache'),
    npm_config_force: 'false',
    npm_config_legacy_peer_deps: 'false',
    npm_config_package_lock: 'true',
  };
}

function normalizePackagePath(value) {
  return value.replace(/^\.\//, '');
}

function assertFile(packageDirectory, packagePath, label) {
  const normalizedPath = normalizePackagePath(packagePath);
  const absolutePath = path.join(packageDirectory, normalizedPath);
  if (!fs.statSync(absolutePath).isFile()) {
    throw new Error(`${label} target is not a file: ${normalizedPath}`);
  }
  return absolutePath;
}

function assertExportTarget(packageDirectory, exportsMap, subpath) {
  const target = exportsMap[subpath];
  if (!target || typeof target !== 'object') {
    throw new Error(`Missing package export: ${subpath}`);
  }
  if (typeof target.types !== 'string' || typeof target.default !== 'string') {
    throw new Error(`Incomplete package export: ${subpath}`);
  }
  assertFile(packageDirectory, target.types, `${subpath} types`);
  assertFile(packageDirectory, target.default, `${subpath} runtime`);
}

function assertNoSibling(specifier, source) {
  const name = specifier.match(/^(?:npm:)?(@nestarc\/[\w.-]+)/)?.[1];
  if (name && name !== '@nestarc/tenancy') {
    throw new Error(`Unexpected Nestarc dependency in ${source}: ${name}`);
  }
}

// Include nested dependencies and optional peers omitted from the install.
function assertStandaloneDependencies(manifest, lock) {
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']) {
    for (const [name, range] of Object.entries(manifest[field] ?? {})) {
      assertNoSibling(name, field);
      assertNoSibling(range, field);
    }
  }
  for (const [location, entry] of Object.entries(lock.packages)) {
    if (!location) continue; // The private consumer fixture itself.
    assertNoSibling(location.split('node_modules/').at(-1), location);
    if (entry.name) assertNoSibling(entry.name, location);
  }
}

function assertStandaloneBuild(packageDirectory) {
  const dist = path.join(packageDirectory, 'dist');
  for (const file of fs.readdirSync(dist, { recursive: true })) {
    if (!/\.(?:js|d\.ts)$/.test(file)) continue;
    const source = fs.readFileSync(path.join(dist, file), 'utf8');
    if (/\b(?:__internalParams|_createItxClient)\b/.test(source)) {
      throw new Error(`Unexpected private Prisma API in ${file}`);
    }
    if (file.endsWith('.d.ts') && /\binteractiveTransactionSupport\b/.test(source)) {
      throw new Error(`Removed transaction option in ${file}`);
    }
    // Inspect imports and require() calls, not comments or CLI help text.
    const imports = ts.preProcessFile(source, true, true);
    for (const ref of [...imports.importedFiles, ...imports.typeReferenceDirectives]) {
      assertNoSibling(ref.fileName, file);
    }
  }
}

function assertInstalledPackageShape(consumerDirectory, tarballPath) {
  const manifestPath = packageManifestPath(
    consumerDirectory,
    '@nestarc/tenancy',
  );
  const packageDirectory = path.dirname(manifestPath);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(consumerDirectory, 'package-lock.json'), 'utf8'));
  const expected = require('../package.json');
  const integrity = 'sha512-' + createHash('sha512').update(fs.readFileSync(tarballPath)).digest('base64');
  if (manifest.name !== expected.name || manifest.version !== expected.version ||
      lock.packages['node_modules/@nestarc/tenancy']?.integrity !== integrity) {
    throw new Error(`Expected the supplied ${expected.name}@${expected.version} tarball (${integrity})`);
  }
  console.log(`[package-consumer] verified ${manifest.name}@${manifest.version} ${integrity}`);
  assertStandaloneDependencies(manifest, lock);
  assertStandaloneBuild(packageDirectory);
  const terms = ['prisma', 'rls', 'prisma-rls', 'postgres', 'postgresql', 'nestjs', 'tenant-isolation', 'rls-check'];
  if (!terms.every(term => manifest.keywords?.includes(term)) ||
      !/Prisma RLS.+read-only doctor/i.test(manifest.description)) {
    throw new Error('Packaged discovery metadata must describe the Prisma RLS and standalone doctor paths');
  }

  if (normalizePackagePath(manifest.main) !== 'dist/index.js') {
    throw new Error(`Unexpected package main: ${String(manifest.main)}`);
  }
  if (normalizePackagePath(manifest.types) !== 'dist/index.d.ts') {
    throw new Error(`Unexpected package types: ${String(manifest.types)}`);
  }

  const exportKeys = Object.keys(manifest.exports ?? {});
  if (exportKeys.join(',') !== '.,./cache,./testing') {
    throw new Error(`Unexpected package exports: ${exportKeys.join(',')}`);
  }
  for (const subpath of exportKeys) {
    assertExportTarget(packageDirectory, manifest.exports, subpath);
  }

  const binTarget = manifest.bin?.tenancy;
  if (
    typeof binTarget !== 'string' ||
    normalizePackagePath(binTarget) !== 'dist/cli/index.js'
  ) {
    throw new Error(`Unexpected tenancy bin target: ${String(binTarget)}`);
  }
  assertFile(packageDirectory, binTarget, 'tenancy bin');

  return { binTarget, packageDirectory };
}

function assertOptionalPeersAbsent(consumerDirectory, packageDirectory) {
  for (const packageName of [
    '@nestjs/cache-manager', 'cache-manager', '@nestjs/event-emitter', '@opentelemetry/api',
  ]) {
    let resolvedFromTenancy = false;
    try {
      require.resolve(packageName, { paths: [packageDirectory] });
      resolvedFromTenancy = true;
    } catch (error) {
      if (error?.code !== 'MODULE_NOT_FOUND') throw error;
    }

    if (
      fs.existsSync(packageManifestPath(consumerDirectory, packageName)) ||
      resolvedFromTenancy
    ) {
      throw new Error(
        `${packageName} must be absent from the minimal consumer`,
      );
    }
  }
}

function assertCommandResult(result, expectedStatus, label) {
  if (result.error) throw result.error;
  if (result.signal) {
    throw new Error(`${label} terminated with signal ${result.signal}`);
  }
  if (result.status !== expectedStatus) {
    throw new Error(
      `${label} exited ${String(result.status)}; expected ${expectedStatus}\n` +
        `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
    );
  }
}

function assertPackagedBin(consumerDirectory, packageShape) {
  const binPath = path.join(consumerDirectory, 'node_modules', '.bin', 'tenancy');
  const targetPath = path.join(
    packageShape.packageDirectory,
    normalizePackagePath(packageShape.binTarget),
  );
  fs.accessSync(binPath, fs.constants.X_OK);
  fs.accessSync(targetPath, fs.constants.X_OK);

  if (fs.realpathSync(binPath) !== fs.realpathSync(targetPath)) {
    throw new Error('Installed tenancy bin link does not resolve to its target');
  }

  const source = fs.readFileSync(targetPath, 'utf8');
  if (!source.startsWith('#!/usr/bin/env node\n')) {
    throw new Error('Installed tenancy bin is missing the Node.js shebang');
  }
  if ((source.match(/^#!/gm) ?? []).length !== 1) {
    throw new Error('Installed tenancy bin must contain exactly one shebang');
  }

  const help = spawnSync(binPath, ['--help'], {
    cwd: consumerDirectory,
    encoding: 'utf8',
  });
  assertCommandResult(help, 0, 'tenancy --help');
  if (help.stderr !== '' || !help.stdout.includes('Usage: npx @nestarc/tenancy')) {
    throw new Error('tenancy --help returned unexpected output');
  }

  const plan = spawnSync(binPath, ['plan', '--json'], { cwd: consumerDirectory, encoding: 'utf8' });
  assertCommandResult(plan, 12, 'tenancy plan with missing host evidence');
  const assessment = JSON.parse(plan.stdout);
  if (assessment.kind !== 'nestarc.adoption-plan' || assessment.schemaVersion !== 1 ||
    assessment.decision !== 'review' || assessment.integration !== 'not_run' || assessment.exitCode !== plan.status) {
    throw new Error('Installed planner did not return a valid review decision');
  }
  for (const pathInPackage of [
    'adoption/plan.schema.json', 'adoption/example.json', 'adoption/release.json',
    'adoption/doctor.md', 'adoption/doctor.json', 'dist/cli/doctor-prisma.js',
    'skills/evaluate-nestjs-multitenancy/SKILL.md',
  ]) assertFile(packageShape.packageDirectory, pathInPackage, 'adoption resource');

  const doctorHelp = spawnSync(binPath, ['doctor', '--help'], { cwd: consumerDirectory, encoding: 'utf8' });
  assertCommandResult(doctorHelp, 0, 'tenancy doctor --help');
  if (!['--manifest', '--from-prisma', '--shared-models'].every(flag => doctorHelp.stdout.includes(flag))) {
    throw new Error('Installed doctor help is missing a table inventory option');
  }
  const doctorDir = fs.mkdtempSync(path.join(consumerDirectory, 'doctor-'));
  const preflight = spawnSync(binPath, ['doctor', '--from-prisma', '--role=app_user', '--json'], {
    cwd: doctorDir, encoding: 'utf8', env: { PATH: process.env.PATH, DATABASE_URL: 'postgresql://unused.invalid' },
  });
  assertCommandResult(preflight, 2, 'tenancy doctor without a schema');
  if (JSON.parse(preflight.stdout).error?.code !== 'INVALID_MANIFEST' || preflight.stderr) {
    throw new Error('Installed doctor failed to reject missing schemas before connecting');
  }

  const previewDir = fs.mkdtempSync(path.join(consumerDirectory, 'preview-'));
  for (const file of ['adoption/example.json', 'examples/quickstart/schema.prisma']) {
    fs.copyFileSync(path.join(packageShape.packageDirectory, file), path.join(previewDir, path.basename(file)));
  }
  const render = spawnSync(binPath, ['render', '--config', 'example.json', '--json'], {
    cwd: previewDir, encoding: 'utf8',
  });
  assertCommandResult(render, 0, 'tenancy render with packaged resources');
  const preview = JSON.parse(render.stdout);
  if (preview.kind !== 'nestarc.tenancy-preview' || preview.applied !== false ||
    !preview.files['tenancy-setup.sql']?.includes('CREATE POLICY') ||
    !preview.files['tenancy.module-setup.ts']?.includes('TenancyModule') ||
    fs.readdirSync(previewDir).length !== 2) {
    throw new Error('Installed renderer did not produce a read-only preview');
  }

  const invalid = spawnSync(
    binPath,
    ['doctor', '--definitely-invalid-package-smoke'],
    { cwd: consumerDirectory, encoding: 'utf8' },
  );
  assertCommandResult(invalid, 2, 'invalid tenancy doctor command');
  if (
    !invalid.stderr.includes('Doctor usage error: Unknown doctor option:') ||
    !invalid.stdout.includes('Usage: npx @nestarc/tenancy doctor')
  ) {
    throw new Error('Invalid tenancy doctor command returned unexpected output');
  }
}

function runProfile(
  workspaceDirectory,
  temporaryDirectory,
  tarballPath,
  profile,
) {
  const consumerDirectory = path.join(temporaryDirectory, profile.id);

  try {
    fs.cpSync(
      path.join(workspaceDirectory, FIXTURE_DIRECTORY),
      consumerDirectory,
      { recursive: true },
    );
    fs.copyFileSync(
      path.join(consumerDirectory, 'templates', profile.fixture),
      path.join(consumerDirectory, 'src', 'smoke.ts'),
    );

    const manifestPath = path.join(consumerDirectory, 'package.json');
    const baseManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const manifest = createConsumerManifest(
      baseManifest,
      profile,
      tarballPath,
    );
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    console.log(`[package-consumer] ${profile.id}: strict fresh install`);
    run('npm', INSTALL_ARGS, {
      cwd: consumerDirectory,
      env: strictInstallEnvironment(temporaryDirectory),
    });
    run('npm', ['ls', '--depth=0'], { cwd: consumerDirectory });

    const packageShape = assertInstalledPackageShape(consumerDirectory, tarballPath);
    if (profile.id === 'public-shape') {
      run(process.execPath, [
        '--test', path.join(workspaceDirectory, 'test', 'package-consumer', 'declaration-guidance.test.mjs'),
      ], { cwd: consumerDirectory });
    }
    if (profile.verifyOptionalPeersAbsent) {
      assertOptionalPeersAbsent(consumerDirectory, packageShape.packageDirectory);
    }

    run('npm', ['run', 'typecheck'], { cwd: consumerDirectory });
    run('npm', ['run', 'build'], { cwd: consumerDirectory });
    run('npm', ['run', 'smoke'], { cwd: consumerDirectory });

    assertPackagedBin(consumerDirectory, packageShape);
  } finally {
    fs.rmSync(consumerDirectory, { recursive: true, force: true });
  }
}

function main(args = process.argv.slice(2)) {
  const input = readTarballOption(args);
  if (input.args.length) throw new Error('Usage: test-package-consumer.js [--tarball <path.tgz>]');
  const workspaceDirectory = path.resolve(__dirname, '..');
  const temporaryDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'nestarc-tenancy-package-consumer-'),
  );

  try {
    const tarballPath = input.tarballPath ?? packPackage(workspaceDirectory, temporaryDirectory);
    for (const profile of PACKAGE_CONSUMER_PROFILES) {
      runProfile(
        workspaceDirectory,
        temporaryDirectory,
        tarballPath,
        profile,
      );
    }
    console.log('[package-consumer] all profiles passed');
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = error.status || 1;
  }
}

module.exports = {
  COMMON_DEPENDENCIES,
  COMMON_DEV_DEPENDENCIES,
  FIXTURE_DIRECTORY,
  INSTALL_ARGS,
  PACKAGE_CONSUMER_PROFILES,
  assertOptionalPeersAbsent,
  assertStandaloneDependencies,
  assertStandaloneBuild,
  assertInstalledPackageShape,
  assertPackagedBin,
  createConsumerManifest,
  main,
  normalizePackagePath,
  packPackage,
  readTarballOption,
};
