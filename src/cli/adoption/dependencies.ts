import { major, satisfies, valid, validRange } from 'semver';
import { Assessment, release } from './contract';
import { objectText, readProject, record, type RecordValue } from './input';

const keys = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const directName = /^node_modules\/((?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+)$/i;
const expectedPeers = Object.keys(release.peerDependencies);

function exact(value: unknown): string | null {
  return typeof value === 'string' && value === valid(value) ? value : null;
}

function range(value: unknown): string | null {
  return typeof value === 'string' && value.trim() && value.length <= 512 &&
    /^[v0-9.xX*~^<>=|+ a-zA-Z-]+$/.test(value) && validRange(value) ? value : null;
}

function sameSpecs(manifest: RecordValue, root: RecordValue): boolean {
  return keys.every(key => {
    const declared = manifest[key] ?? {};
    const locked = root[key] ?? {};
    return record(declared) && record(locked) &&
      Object.keys(declared).length === Object.keys(locked).length &&
      Object.keys(declared).every(name => typeof declared[name] === 'string' && declared[name] === locked[name]);
  });
}

function checkReverse(path: string, pkg: RecordValue, target: Assessment): void {
  const peers = pkg.peerDependencies;
  const name = directName.exec(path)?.[1];
  const version = exact(pkg.version);
  const known = name && Object.prototype.hasOwnProperty.call(release.reversePeers, name) ? release.reversePeers[name] : undefined;
  // Optional peer metadata can be absent from an incomplete lock. Preserve
  // reviewed exclusions, even when the app's entry contradicts the release.
  if (known && version && known[version]) {
    const required = known[version];
    if (!satisfies(release.version, required)) {
      target.add('blocked', 'REVERSE_PEER', `${name}@${version}`, release.version, required);
      return;
    }
  }
  if (peers !== undefined && !record(peers)) {
    target.add('review', 'REVERSE_UNKNOWN', 'package-lock.json', null, 'valid peer metadata');
    return;
  }
  if (!peers || !(release.name in peers)) {
    if (known) target.add('review', 'REVERSE_UNKNOWN', 'package-lock.json', null, 'review integration peer metadata');
    return;
  }
  const required = range(peers[release.name]);
  if (!name || !version || !required) {
    target.add('review', 'REVERSE_UNKNOWN', 'package-lock.json', null, 'unambiguous reverse peer range');
    return;
  }
  const fits = satisfies(release.version, required);
  target.add(fits ? 'candidate' : 'blocked', fits ? 'PEER_ACCEPTED' : 'REVERSE_PEER',
    `${name}@${version}`, release.version, required);
}

function checkModule(root: string, result: Assessment) {
  const text = readProject(root, 'tsconfig.json');
  const ts = text && objectText(text, true);
  const options = ts && ts.compilerOptions;
  if (!ts || ts.extends !== undefined || !record(options) ||
    ![options.module, options.moduleResolution].every(v => typeof v === 'string' && v.toLowerCase() === 'nodenext')) {
    result.add('review', 'MODULE_REVIEW', 'tsconfig.json', null, 'explicit NodeNext module and moduleResolution for NestJS 12');
  }
}

/** Only inspect the root app and exact lockfile entries. No resolution, install, or project imports. */
export function inspectDependencies(root: string, node: string, result: Assessment, releaseIntegrity?: string) {
  const check = (name: string, version: string | null, required: string, code: string) => {
    if (!version) result.add('review', 'VERSION_UNKNOWN', name, null, 'exact version satisfying ' + required);
    else if (!satisfies(version, required)) result.add('blocked', code, name, version, required);
    else result.add('candidate', 'VERSION_ACCEPTED', name, version, required);
  };
  check('node', node, release.engines.node, 'NODE_RANGE');
  const source = readProject(root, 'package.json');
  const manifest = source ? objectText(source) : {};
  if (!source) result.add('review', 'MANIFEST_MISSING', 'package.json', null, 'one npm app');
  if ('workspaces' in manifest || ('packageManager' in manifest && !String(manifest.packageManager).startsWith('npm@'))
    || (record(manifest.prisma) && 'schema' in manifest.prisma)
    || readProject(root, 'npm-shrinkwrap.json', 16 * 1024 * 1024) !== undefined) {
    result.add('review', 'PROJECT_LAYOUT', 'package.json', null, 'a single npm package without workspaces');
  }
  if (record(manifest.engines) && 'node' in manifest.engines) {
    const required = range(manifest.engines.node);
    if (required) check('package.json#engines.node', node, required, 'NODE_RANGE');
    else result.add('review', 'ENGINE_UNKNOWN', 'package.json', null, 'valid node engine range');
  }

  const content = readProject(root, 'package-lock.json', 16 * 1024 * 1024);
  const lock = content && objectText(content);
  if (!lock || lock.lockfileVersion !== 3 || !record(lock.packages) || !record(lock.packages[''])) {
    result.add('review', 'LOCK_REQUIRED', 'package-lock.json', null, 'npm lockfileVersion 3 with root package');
    return;
  }
  const packages = lock.packages;
  if (!sameSpecs(manifest, lock.packages[''])) {
    result.add('review', 'STALE_LOCK', 'package-lock.json', null, 'root dependency specs matching package.json');
  }

  const declared = new Map<string, unknown>();
  for (const key of keys) {
    const group = manifest[key];
    if (record(group)) {
      for (const [name, spec] of Object.entries(group)) {
        if (!declared.has(name)) declared.set(name, spec);
        if (typeof spec === 'string' && spec.startsWith('npm:')) {
          result.add('review', 'PACKAGE_ALIAS', 'package.json', null, 'unaliased dependencies');
        }
        if (name.startsWith('@nestarc/') && !record(packages['node_modules/' + name])) {
          result.add('review', 'REVERSE_UNKNOWN', 'package-lock.json', null, 'resolved integration package');
        }
      }
    }
  }
  for (const [path, entry] of Object.entries(packages)) {
    if (!record(entry) || entry.link || (path && !path.startsWith('node_modules/'))) {
      result.add('review', 'PROJECT_LAYOUT', 'package-lock.json', null, 'ordinary dependency entries');
      continue;
    }
    if (path && !directName.test(path) && [...expectedPeers, release.name].some(name => path.endsWith('/node_modules/' + name))) {
      result.add('review', 'MULTIPLE_RESOLUTIONS', 'package-lock.json', null, 'unambiguous peer versions');
    }
    if (path) checkReverse(path, entry, result);
  }

  const versions = new Map<string, string | null>();
  function resolved(name: string) {
    if (versions.has(name)) return versions.get(name)!;
    const entry = packages['node_modules/' + name];
    const version = record(entry) ? exact(entry.version) : null;
    const spec = range(declared.get(name));
    if (version && ((record(entry) && 'name' in entry && entry.name !== name)
      || (declared.has(name) && (!spec || !satisfies(version, spec))))) {
      result.add('review', 'SPEC_MISMATCH', name, version, 'matching registry dependency range');
    }
    versions.set(name, version);
    return version;
  }

  for (const [name, required] of Object.entries(release.peerDependencies)) {
    if (release.peerDependenciesMeta[name]?.optional && !declared.has(name) && !packages['node_modules/' + name]) continue;
    const version = resolved(name);
    check(name, version, required, 'PEER_RANGE');
    if (version && !declared.has(name) && !release.peerDependenciesMeta[name]?.optional) {
      result.add('review', 'INDIRECT_PEER', name, version, 'direct app dependency');
    }
  }
  const previous = resolved(release.name);
  if (declared.has(release.name) && !previous) {
    result.add('review', 'VERSION_UNKNOWN', release.name, null, 'resolved installed version');
  } else if (previous && !declared.has(release.name)) {
    result.add('review', 'INDIRECT_PEER', release.name, previous, 'confirm a direct app dependency');
  } else if (previous && previous !== '0.16.7' && previous !== '0.17.0' && previous !== release.version) {
    result.add('review', 'PATH_UNKNOWN', release.name, previous, 'review release-by-release migration');
  } else if (previous) {
    result.add('candidate', 'INSTALLED_VERSION', release.name, previous, release.version);
    const entry = packages['node_modules/' + release.name] as RecordValue;
    if (previous === release.version && (!releaseIntegrity || entry.integrity !== releaseIntegrity)) {
      result.add('review', 'ARTIFACT_UNVERIFIED', 'package-lock.json', null, 'releaseIntegrity matching the reviewed npm artifact');
    }
  }
  const common = resolved('@nestjs/common');
  const core = resolved('@nestjs/core');
  if (common !== core) result.add('review', 'NEST_PAIR', '@nestjs/core', core, 'match @nestjs/common');
  if (core && major(core) === 12) checkModule(root, result);
  const client = resolved('@prisma/client');
  const cli = resolved('prisma');
  if (!cli || cli !== client) result.add('review', 'PRISMA_PAIR', 'prisma', cli, 'verify Prisma CLI and client pair');
  // An unreadable version is different from a confirmed new dependency.
  return declared.has(release.name) && !previous ? undefined : previous;
}
