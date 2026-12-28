import { opendirSync } from 'node:fs';
import { join } from 'node:path';
import { isValidPostgresIdentifier } from '../postgres-safety';
import { parseModels, scanPrismaLine, type ParsedModel } from './prisma-schema-parser';
import { readProject, requireInput } from './project-input';

export type Schema = { text: string; models: ParsedModel[]; provider: string };

// Reading only the entry point of a split schema could silently leave tables
// out of an assessment, setup preview or diagnostic. Inspect names, never load other files.
function requireSingleSchema(root: string, selected: string) {
  let remaining = 4096;
  function visit(directory: string, depth: number) {
    requireInput(depth <= 8, 'Schema layout too deep.');
    const dir = opendirSync(directory);
    try {
      for (let item = dir.readSync(); item; item = dir.readSync()) {
        requireInput(--remaining >= 0, 'Schema layout too large.');
        const full = join(directory, item.name);
        if (item.name.endsWith('.prisma')) {
          requireInput(full === selected, 'Multiple Prisma files require review.');
        }
        if (depth > 0 || item.name === 'prisma') {
          requireInput(!item.isSymbolicLink(), 'Symlinked Prisma directories require review.');
          if (item.isDirectory()) visit(full, depth + 1);
        }
      }
    } finally { dir.closeSync(); }
  }
  visit(root, 0);
}

export function loadSchema(root: string): Schema {
  const main = readProject(root, 'schema.prisma');
  const nested = readProject(root, 'prisma/schema.prisma');
  const text = main ?? nested;
  requireInput(text && !(main !== undefined && nested !== undefined), 'Expected one schema.prisma at the root or in prisma/.');
  requireSingleSchema(root, join(root, main ? 'schema.prisma' : 'prisma/schema.prisma'));
  let inComment = false;
  let depth = 0;
  let inDatasource = false;
  let sources = 0;
  let count = 0;
  const providers: string[] = [];
  for (const line of text.split('\n')) {
    const scan = scanPrismaLine(line, inComment);
    inComment = scan.inBlockComment;
    const body = scan.content.trim();
    if (depth === 0 && body) {
      requireInput(/^(datasource|model|generator|enum)\s+\S+\s*\{$/.test(body), 'Unsupported or ambiguous Prisma block.');
      inDatasource = body.startsWith('datasource');
      if (inDatasource) sources++;
      if (body.startsWith('model')) count++;
    } else if (inDatasource && /^provider\b/.test(body)) {
      const match = /^provider\s*=\s*"([a-z0-9]+)"$/.exec(body);
      requireInput(match, 'Expected a literal Prisma datasource provider.');
      providers.push(match[1]);
    }
    depth += scan.braceDelta;
    requireInput(depth === 0 || depth === 1, 'Unbalanced Prisma blocks.');
  }
  requireInput(!depth && !inComment && sources === 1 && providers.length === 1,
    'Expected one complete Prisma datasource.');
  const models = parseModels(text);
  const tableNames = new Set(models.map(m => JSON.stringify([m.schemaName ?? 'public', m.tableName])));
  requireInput(count && count === models.length && new Set(models.map(m => m.modelName)).size === count
    && tableNames.size === count && models.every(m => isValidPostgresIdentifier(m.tableName)
      && isValidPostgresIdentifier(m.schemaName ?? 'public')), 'Expected distinct models and PostgreSQL tables.');
  return { text, models, provider: providers[0] };
}
