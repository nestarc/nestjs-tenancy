// The starter pins an already published artifact. It can lag the CLI while a
// release is built. Its digest and commit describe only that starter.
export const starterRelease = require('../../../adoption/release.json') as {
  name: string;
  version: string;
  gitHead: string;
  integrity: string;
  reversePeers: Record<string, Record<string, string> | undefined>;
  engines: { node: string };
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional: boolean } | undefined>;
};

// A tarball cannot embed its own registry digest. Use the running package's
// metadata for the offline target and a separately reviewed pin for its bytes.
const { name, version, engines, peerDependencies, peerDependenciesMeta } =
  require('../../../package.json') as Pick<typeof starterRelease,
    'name' | 'version' | 'engines' | 'peerDependencies' | 'peerDependenciesMeta'>;
export const release = {
  name, version, engines, peerDependencies, peerDependenciesMeta,
  reversePeers: starterRelease.reversePeers,
};

const outcomes = {
  candidate: [0, 'Compare with direct RLS. If selected, verify in a disposable copy before adopting.'],
  skip: [10, 'Keep the existing solution or evaluate a different approach.'],
  blocked: [11, 'Stop. Resolve the blockers without forcing peers or automatically downgrading.'],
  review: [12, 'Confirm the missing evidence and run the same plan again.'],
} as const;
type Decision = keyof typeof outcomes;
type Change = 'yes' | 'no' | 'unknown' | 'n/a';
type Issue = {
  level: Decision;
  code: string;
  source: string;
  observed: string | null;
  expected: string;
};

export const tests = [
  'clean-install', 'strict-build', 'policy-drift', 'doctor-active',
  'authenticated-http', 'cross-write', 'rollback', 'pool-reuse',
];

export class Assessment {
  readonly issues: Issue[] = [];
  readonly changes: Record<'schema' | 'policies' | 'backfill', Change> = {
    schema: 'unknown', policies: 'unknown', backfill: 'unknown',
  };

  add(level: Decision, code: string, source: string, observed: string | null, expected: string) {
    this.issues.push({ level, code, source, observed, expected });
  }

  finish(worker?: boolean) {
    const decision = (['skip', 'blocked', 'review', 'candidate'] as const)
      .find(d => this.issues.some(issue => issue.level === d))!;
    const [exitCode, next] = outcomes[decision];
    return {
      kind: 'nestarc.adoption-plan', schemaVersion: 1, scope: 'project',
      package: release.name, version: release.version, decision, exitCode,
      issues: this.issues.filter(issue => issue.level === decision ||
        (decision === 'blocked' && issue.level === 'review')),
      changes: decision === 'skip' ? { schema: 'n/a', policies: 'n/a', backfill: 'n/a' } : this.changes,
      requiredTests: decision === 'candidate' ? [...tests, ...(worker ? ['worker-retry'] : [])] : [],
      integration: 'not_run', next,
    };
  }
}
