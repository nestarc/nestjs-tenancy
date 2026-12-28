import { parseArgs } from 'node:util';
import type { CliIo } from '../index';
import { Assessment, release } from './contract';
import { inspectDependencies } from './dependencies';
import { InputError, projectRoot, readConfig, requireInput, type Config } from './input';
import { inspectSchema, preview } from './schema';

function plan(root: string, config: Config) {
  const result = new Assessment();
  if (config.goal === 'audit') result.add('skip', 'OTHER_GOAL', 'goal', config.goal, 'db-isolation');
  if (config.architecture === 'database-per-tenant') {
    result.add('skip', 'WRONG_ARCHITECTURE', 'architecture', config.architecture, 'shared-postgres-prisma');
  }
  if (config.existingProof === 'complete') {
    result.add('skip', 'REUSE_EXISTING', 'existingProof', 'complete', 'unmet requirement');
  }
  if (result.issues.length) return result.finish();

  const evidence = [
    ['goal', 'GOAL_UNKNOWN', 'db-isolation'],
    ['architecture', 'ARCHITECTURE_UNKNOWN', 'shared-postgres-prisma'],
    ['release', 'RELEASE_UNKNOWN', 'reviewed'],
    ['existingProof', 'PROOF_UNKNOWN', 'incomplete'],
    ['membership', 'MEMBERSHIP_UNKNOWN', 'verified'],
  ] as const;
  for (const [key, code, expected] of evidence) {
    if (config[key] !== expected) result.add('review', code, key, config[key] ?? null, expected);
  }
  if (!config.role) result.add('review', 'ROLE_UNKNOWN', 'role', null, 'restricted, non-owner runtime role');
  else if (config.role !== 'restricted') result.add('blocked', 'ROLE_UNSAFE', 'role', config.role, 'restricted');
  if (!config.transactions) {
    result.add('review', 'TRANSACTIONS_UNKNOWN', 'transactions', null, 'explicit or none');
  } else if (config.transactions === 'legacy') {
    result.add('blocked', 'MIGRATE_TRANSACTIONS', 'transactions', config.transactions, 'migrate to explicit helpers on 0.16.7 first');
  }
  if (config.worker === undefined) result.add('review', 'WORKER_UNKNOWN', 'worker', null, 'true or false');
  const installed = inspectDependencies(root, config.node ?? process.versions.node, result, config.releaseIntegrity);
  if (installed !== undefined && installed !== release.version) {
    if (!config.dependencies) result.add('review', 'DEPENDENCY_UNKNOWN', 'dependencies', null, 'confirm dependency changes');
    else if (config.dependencies === 'forbidden') {
      result.add('blocked', 'DEPENDENCY_FORBIDDEN', 'dependencies', 'forbidden', 'allowed');
    }
  }
  inspectSchema(root, config, result);
  result.add('candidate', 'DRIFT_AND_ISOLATION', 'goal', 'db-isolation', 'verify on a disposable PostgreSQL instance');
  return result.finish(config.worker);
}

function text(result: ReturnType<typeof plan> | ReturnType<typeof preview>) {
  if ('files' in result) {
    return Object.entries(result.files).map(([name, value]) => `--- ${name} ---\n${value}`).join('\n\n')
      + '\n\nPreview only. Review role grants, policies and authentication before applying.';
  }
  const { schema, policies, backfill } = result.changes;
  return [
    `${result.package}@${result.version} — ${result.decision} (integration not run)`,
    ...result.issues.map(i => `${i.code} ${i.source} [${i.observed ?? 'unknown'}] → ${i.expected}`),
    `Changes: schema=${schema}, policies=${policies}, backfill=${backfill}`,
    ...result.requiredTests,
    result.next,
  ].join('\n');
}

export function runAdoption(command: 'plan' | 'render', args: string[], io: CliIo) {
  const usage = `tenancy ${command} --project <directory> --config <relative.json> [--target ${release.version}] [--json]`;
  try {
    const { values, tokens } = parseArgs({
      args, tokens: true, options: {
        project: { type: 'string' }, config: { type: 'string' }, target: { type: 'string' },
        json: { type: 'boolean' }, help: { type: 'boolean' },
      },
    });
    requireInput(tokens.length === Object.keys(values).length, 'Unexpected or duplicate option.');
    requireInput(!values.help || !values.json, 'Choose either --help or --json.');
    if (values.help) {
      io.log(usage + '\nReads local files only. Omit --config on plan to report missing evidence.');
      return 0;
    }
    requireInput(values.target === undefined || values.target === release.version, 'Use the CLI version matching the target.');
    requireInput(values.project !== '', 'Expected a project directory.');
    const root = projectRoot(values.project ?? '.');
    const config = readConfig(root, values.config);
    const result = command === 'plan' ? plan(root, config) : preview(root, config);
    io.log(values.json ? JSON.stringify(result) : text(result));
    return result.exitCode;
  } catch (error) {
    const message = error instanceof InputError ? error.message : 'Check CLI options and readable project files.';
    if (args.includes('--json')) {
      io.log(JSON.stringify({ kind: 'nestarc.adoption-error', schemaVersion: 1, command, exitCode: 2, message }));
    } else {
      io.error(message + '\n' + usage);
    }
    return 2;
  }
}
