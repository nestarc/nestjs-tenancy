# Prisma RLS checks in CI with standalone doctor

Use the CLI if your app already sets the authorized customer ID in each transaction and you want to audit Postgres row-level security. Keep the NestJS module, Prisma client and transaction code you have. The diagnostic path needs no `init`, module registration, Prisma extension or SQL generation.

## Run the published CLI

**npm 0.18.0** supports a single table, a batch manifest or Prisma discovery. Verify the [Node and peer requirements](../README.md#requirements) even for CLI use. Install into the app's development dependencies or a separate npm tools directory. Use the local binary so a CI run cannot silently fetch a different version.

```sh
npm install --save-dev --save-exact --strict-peer-deps @nestarc/tenancy@0.18.0
./node_modules/.bin/tenancy doctor --help
```

Review the lockfile. Save the [sample inventory](./doctor.json) as `doctor.json` in the working directory. Copy it from `node_modules/@nestarc/tenancy/adoption/doctor.json` or use the example below.

```json
{
  "schemaVersion": 1,
  "defaults": {
    "role": "app_user",
    "dbSettingKey": "app.current_tenant",
    "tenantColumn": "tenant_id",
    "tenantA": "A",
    "tenantB": "B"
  },
  "tables": [
    { "table": "public.orders" },
    { "table": "public.invoices" }
  ]
}
```

Use the physical table and column names, including Prisma mappings. List all tenant-scoped tables and review this list on every migration. Put the role, setting, column and two distinct fixture IDs in the file when using `--manifest`. Override values per table where needed. Use valid UUIDs for UUID columns. A shared reference table such as `public.countries` needs a separate privilege check.

In an isolated environment, seed both tenants in every listed table. Supply the runtime application connection as the CI secret `APP_DATABASE_URL`. Use a non-owner role without superuser or `BYPASSRLS` privileges. Keep the URL out of the manifest, command arguments and logs.

```sh
npm ci --include=dev --strict-peer-deps
DATABASE_URL="${APP_DATABASE_URL:?}" ./node_modules/.bin/tenancy doctor --manifest=doctor.json --active --json
```

For a single table, run this instead.

```sh
DATABASE_URL="${APP_DATABASE_URL:?}" ./node_modules/.bin/tenancy doctor \
  --table=public.orders --role=app_user --active --tenant-a=A --tenant-b=B --json
```

## Derive the inventory from Prisma

**New in 0.18.0.** From the application directory, use the locally installed CLI to derive the inventory from the schema.

```sh
DATABASE_URL="${APP_DATABASE_URL:?}" ./node_modules/.bin/tenancy doctor \
  --from-prisma --shared-models=Country --role=app_user \
  --active --tenant-a=A --tenant-b=B --json
```

For the same schema this checks `public.orders` and `public.invoices` in one process. The CLI reads one regular `schema.prisma` in the current directory or in `prisma/`. It uses `@@schema`, `@@map` and `@map`. It does not load the app, execute Prisma configuration, install `@prisma/internals` or read `.env`. Supply the environment explicitly.

- List intentionally shared Prisma model names separated by commas. Omit `--shared-models` if all models are scoped. The reader rejects unknown names, a shared model mapped to the tenant column, or an empty scope.
- Scoped models require a single required Prisma String mapped to a supported text or UUID column. The default physical column is `tenant_id`. Use `--tenant-column` for another common name. Set `--db-setting-key` if the policy uses a different setting.
- The reader accepts a limited single-file PostgreSQL schema. Review split schemas, non-default database schema selection, views, mixed tenant columns and unsupported types manually. Use a reviewed `--manifest` for targets that cannot be inferred. Check migrations for unmanaged tables and implicit join tables.
- Choose exactly one of `--table`, `--manifest` and `--from-prisma`. Batch modes support `--concurrency` (default 4) and `--timeout-ms` (default 60000). The latter limits admission of work. Budget for connection and cleanup time separately.

## Decide whether CI can proceed

Require exit 0 and one valid JSON object with `schemaVersion: 1`. For batch output, compare `results[].target` with your expected inventory. Omit `--active` for a catalog-only check.

| Exit | Meaning | What to do |
| --- | --- | --- |
| 0 | Healthy for the selected checks | Continue to the application's authorization and write tests. |
| 1 | A finding or an inconclusive probe | Stop. Inspect each table's `checks`. If a tenant has no visible fixture row, investigate the data and policy, reseed as appropriate and rerun. |
| 2 | Invalid input or a connection, query or execution error | Stop. Review the inventory, role, connection and command. |

The audit checks the Tenancy policy contract including roles, RLS state, indexes, scoped CRUD grants, policy expressions and restrictive guards. A different valid policy design can produce findings. Review custom policies against their own requirements. The read-only probe checks visibility with no tenant and with A and B, plus cleanup after commit and rollback. Test membership, writes, workers and the application's own connection pool separately.

On npm 0.17.0 the static `check` can report missing policies for a shared table with only `GRANT SELECT`. Preserve the restricted grant and inspect the SQL independently. See [read-only shared tables](./README.md#read-only-shared-tables) for the fix in 0.18.0.

To remove this diagnostic step, remove its CI command, inventory and development dependency. The diagnostic makes no database migrations. In this repository, `npm run test:doctor` exercises the sample against an owned disposable PostgreSQL cluster using Docker Compose or an absolute `TENANCY_PG_BIN` directory containing `initdb` and `pg_ctl`.
