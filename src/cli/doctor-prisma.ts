import { InputError, projectRoot } from './project-input';
import { loadSchema, type Schema } from './prisma-project';
import type { DoctorManifest } from './doctor-batch';
import {
  DEFAULT_TENANT_COLUMN,
  DOCTOR_SCHEMA_VERSION,
  type DoctorPrismaCliOptions,
} from './doctor-contract';
import { resolveTenantColumn } from './tenant-column';

// Reuse the strict single-file reader and the batch validator. Never import
// project code, execute Prisma, or assume a missing column means "shared".
export function prismaInventory(
  { defaults, sharedModels }: Pick<DoctorPrismaCliOptions, 'defaults' | 'sharedModels'>,
  cwd = process.cwd(),
): DoctorManifest | string {
  let schema: Schema;
  try {
    schema = loadSchema(projectRoot(cwd));
  } catch (error) {
    const reason = error instanceof InputError ? error.message : 'Could not read the Prisma schema.';
    return `${reason} Review the inventory or use --manifest.`;
  }
  if (schema.provider !== 'postgresql') return '--from-prisma requires a PostgreSQL datasource.';
  const shared = new Set(sharedModels);
  const column = defaults.tenantColumn ?? DEFAULT_TENANT_COLUMN;
  const tables: DoctorManifest['tables'] = [];
  for (const model of schema.models) {
    if (shared.delete(model.modelName)) {
      if (model.fields?.some(field => field.columnName === column)) {
        return 'A shared model maps the tenant column. Review --shared-models or use --manifest.';
      }
      continue;
    }
    try {
      resolveTenantColumn(model, column);
    } catch {
      return 'Each scoped model needs one required text or UUID tenant column. Review --tenant-column, list intentionally shared models in --shared-models, or use --manifest.';
    }
    tables.push({ table: `${model.schemaName ?? 'public'}.${model.tableName}` });
  }
  if (shared.size) return 'Unknown Prisma model in --shared-models. Use model names, not mapped table names.';
  if (!tables.length) return 'No tenant-scoped models to audit.';
  return { schemaVersion: DOCTOR_SCHEMA_VERSION, defaults, tables };
}
