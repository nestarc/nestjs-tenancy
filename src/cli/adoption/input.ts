import { parseTree, type Node, type ParseError } from 'jsonc-parser';
import { valid } from 'semver';
import { isValidPostgresSettingKey } from '../../postgres-safety';
import { EXTRACTOR_TYPES, type InitResponse } from '../init';
import { InputError, readProject, requireInput } from '../project-input';

export { InputError, projectRoot, readProject, requireInput } from '../project-input';
export type RecordValue = Record<string, unknown>;
export function record(value: unknown): value is RecordValue {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// JSONC is allowed only for tsconfig. Reject duplicate properties rather than
// treating two contradictory policy settings as the last one wins.
export function objectText(text: string, comments = false): RecordValue {
  const errors: ParseError[] = [];
  const tree = parseTree(text, errors, { disallowComments: !comments, allowTrailingComma: comments });
  requireInput(tree?.type === 'object' && !errors.length, 'Expected a valid JSON object.');
  function decode(node: Node): unknown {
    if (node.type === 'array') return node.children!.map(decode);
    if (node.type !== 'object') return node.value;
    const output: RecordValue = Object.create(null);
    for (const p of node.children!) {
      const [key, value] = p.children!;
      requireInput(!(key.value in output), 'Duplicate JSON field.');
      output[key.value] = decode(value);
    }
    return output;
  }
  return decode(tree) as RecordValue;
}

const choices = {
  goal: ['db-isolation', 'audit'],
  architecture: ['shared-postgres-prisma', 'database-per-tenant'],
  existingProof: ['complete', 'incomplete'],
  release: ['reviewed', 'unresolved', 'preview'],
  dependencies: ['allowed', 'forbidden'],
  policy: ['new', 'verified'],
  migration: ['allowed', 'forbidden'],
  membership: ['verified', 'unknown'],
  role: ['restricted', 'owner', 'superuser', 'bypassrls'],
  transactions: ['explicit', 'none', 'legacy'],
} as const;

type Setup = Omit<InitResponse, 'sharedModels'>;
export type Config = { [K in keyof typeof choices]?: typeof choices[K][number] } & {
  node?: string;
  releaseIntegrity?: string;
  worker?: boolean;
  sharedModels?: string[];
  readOnlySharedModels?: string[];
  backfillModels?: string[];
  setup?: Setup;
};

const modelName = /^[_\p{ID_Start}][_\p{ID_Continue}]*$/u;
function modelNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(x => typeof x === 'string' && modelName.test(x))
    && value.length === new Set(value).size;
}

export function readConfig(root: string, name?: string): Config {
  if (name === undefined) return {};
  requireInput(name.endsWith('.json'), 'Use a project-relative .json configuration.');
  const content = readProject(root, name.replace(/^\.\//, ''), 64 * 1024);
  requireInput(content !== undefined, 'Configuration not found.');
  const config = objectText(content);
  const allowed = new Set([...Object.keys(choices), 'schemaVersion', 'node', 'releaseIntegrity', 'worker', 'sharedModels', 'readOnlySharedModels', 'backfillModels', 'setup']);
  requireInput(config.schemaVersion === 1 && Object.keys(config).every(k => allowed.has(k)),
    'Expected schemaVersion 1 and known configuration fields.');
  for (const [key, options] of Object.entries(choices)) {
    requireInput(!(key in config) || options.some(option => option === config[key]), `Invalid ${key} setting.`);
  }
  requireInput(!('node' in config) || (typeof config.node === 'string' && valid(config.node) === config.node), 'Expected an exact Node version.');
  requireInput(!('releaseIntegrity' in config) || (typeof config.releaseIntegrity === 'string'
    && /^sha512-[A-Za-z0-9+/]{86}==$/.test(config.releaseIntegrity)), 'Expected a reviewed npm sha512 integrity value.');
  requireInput(!('worker' in config) || typeof config.worker === 'boolean', 'Expected a worker boolean.');
  for (const k of ['sharedModels', 'readOnlySharedModels', 'backfillModels']) {
    requireInput(!(k in config) || modelNames(config[k]), 'Expected distinct Prisma model names.');
  }
  if (modelNames(config.readOnlySharedModels)) {
    const shared = config.sharedModels;
    requireInput(modelNames(shared) && config.readOnlySharedModels.every(name => shared.includes(name)),
      'readOnlySharedModels must be a subset of sharedModels.');
  }
  if ('setup' in config) {
    const s = config.setup;
    requireInput(record(s) && Object.keys(s).every(k =>
      ['extractor', 'tenantFormat', 'customRegex', 'dbSettingKey', 'autoInject'].includes(k))
      && EXTRACTOR_TYPES.some(option => option === s.extractor)
      && typeof s.autoInject === 'boolean' && isValidPostgresSettingKey(s.dbSettingKey),
    'Provide an extractor, a boolean autoInject and a valid dbSettingKey.');
    if (s.tenantFormat === 'Custom') {
      requireInput(typeof s.customRegex === 'string' && s.customRegex.length > 0, 'Custom tenant IDs require a pattern.');
      try { new RegExp(s.customRegex); } catch { throw new InputError('Invalid customRegex.'); }
    } else {
      requireInput(s.tenantFormat === 'UUID' && !('customRegex' in s), 'Choose UUID or Custom with a pattern.');
    }
  }
  return config as Config;
}
