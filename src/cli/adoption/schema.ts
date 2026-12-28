import { DEFAULT_DB_SETTING_KEY } from '../../tenancy.constants';
import { comparePolicies } from '../check';
import { renderSetup } from '../init';
import { loadSchema, type Schema } from '../prisma-project';
import type { ParsedModel } from '../prisma-schema-parser';
import { resolveTenantColumn } from '../tenant-column';
import { Assessment, release } from './contract';
import { InputError, readProject, requireInput, type Config } from './input';

function scopedModels(models: ParsedModel[], config: Config): ParsedModel[] {
  const shared = config.sharedModels ?? [];
  const backfill = config.backfillModels ?? [];
  const listed = [...shared, ...backfill];
  requireInput(listed.every(name => models.some(m => m.modelName === name)) &&
    new Set(listed).size === listed.length, 'Unknown model or overlapping shared and backfill lists.');
  const scoped = models.filter(m => !shared.includes(m.modelName));
  requireInput(scoped.length, 'No tenant-scoped models to review.');
  return scoped;
}

export function inspectSchema(root: string, config: Config, result: Assessment) {
  let schema: Schema;
  let scoped: ParsedModel[];
  try {
    schema = loadSchema(root);
    scoped = scopedModels(schema.models, config);
  } catch {
    result.add('review', 'SCHEMA_UNKNOWN', 'schema.prisma', null, 'one readable schema with explicit, distinct model classifications');
    return;
  }
  if (schema.provider !== 'postgresql') {
    result.add('blocked', 'PROVIDER_UNSUPPORTED', 'datasource.provider', null, 'postgresql');
    return;
  }

  if (!config.sharedModels) {
    result.add('review', 'CLASSIFY_MODELS', 'sharedModels', null, 'explicit shared list, possibly empty');
  }
  const fields = new Set<string>();
  let invalid = false;
  for (const model of scoped) {
    const backfill = config.backfillModels?.includes(model.modelName);
    const missing = !model.fields!.some(f => f.columnName === 'tenant_id');
    if (backfill && missing) continue;
    if (backfill || missing) {
      invalid = true;
      result.add('review', 'OWNERSHIP_UNKNOWN', model.modelName, null,
        'map tenant_id or review row ownership before classifying a missing column');
      continue;
    }
    try {
      fields.add(resolveTenantColumn(model, 'tenant_id').fieldName);
    } catch {
      invalid = true;
      result.add('review', 'COLUMN_INVALID', model.modelName, null, 'one required String mapped to tenant_id (text or UUID)');
    }
  }
  if (fields.size > 1 && config.setup?.autoInject !== false) {
    result.add('review', 'FIELD_MISMATCH', 'schema.prisma', null, 'align tenant field names or turn off auto-injection');
  }
  const needsColumn = Boolean(config.backfillModels?.length);
  if (!invalid) {
    result.changes.schema = result.changes.backfill = needsColumn ? 'yes' : 'no';
  }
  if (config.policy === 'new' || needsColumn) {
    result.changes.policies = 'yes';
  } else if (config.policy === 'verified') {
    const sql = readProject(root, 'tenancy-setup.sql');
    const key = config.setup?.dbSettingKey ?? DEFAULT_DB_SETTING_KEY;
    if (!sql || !comparePolicies(schema.text, sql, key, 'tenant_id', config.sharedModels, config.readOnlySharedModels).inSync) {
      result.add('review', 'POLICY_DRIFT', 'tenancy-setup.sql', null, 'reviewed SQL matching the current schema and setting key');
    } else {
      result.changes.policies = 'no';
    }
  } else {
    result.add('review', 'POLICY_UNKNOWN', 'policy', null, 'new or verified');
  }
  if (result.changes.policies === 'yes') {
    if (config.migration === 'forbidden') result.add('blocked', 'MIGRATION_FORBIDDEN', 'migration', 'forbidden', 'allowed');
    else if (!config.migration) result.add('review', 'MIGRATION_UNKNOWN', 'migration', null, 'confirm migration permission');
  }
  result.add('candidate', 'TENANT_MODELS', 'schema.prisma', scoped.map(m => m.modelName).join(', '),
    'confirm every model and test both tenants on every scoped table');
}

/** This is a review artifact. It never writes or executes the two generated files. */
export function preview(root: string, config: Config) {
  const { setup, sharedModels, readOnlySharedModels } = config;
  requireInput(setup && sharedModels && !config.backfillModels?.length,
    'Render requires setup, sharedModels and a schema with all required tenant columns.');
  const { models, text, provider } = loadSchema(root);
  requireInput(provider === 'postgresql', 'Expected a PostgreSQL datasource.');
  const scoped = scopedModels(models, config);
  let rendered;
  try {
    rendered = renderSetup(models, { ...setup, sharedModels, readOnlySharedModels });
  } catch {
    throw new InputError('Check tenant_id mappings, column types and auto-injection field names.');
  }
  requireInput(comparePolicies(text, rendered.sql, setup.dbSettingKey, 'tenant_id', sharedModels, readOnlySharedModels).inSync,
    'Generated SQL did not pass the schema drift check.');
  return {
    kind: 'nestarc.tenancy-preview', schemaVersion: 1, package: release.name, version: release.version,
    applied: false, integration: 'not_run', exitCode: 0,
    tables: scoped.map(m => ({ model: m.modelName, schema: m.schemaName ?? 'public', table: m.tableName })),
    sharedModels,
    readOnlySharedModels: readOnlySharedModels ?? [],
    files: { 'tenancy-setup.sql': rendered.sql, 'tenancy.module-setup.ts': rendered.moduleSetup },
  };
}
