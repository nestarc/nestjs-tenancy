# Evaluate tenant isolation for NestJS, Prisma and PostgreSQL

What happens if an order query omits the company filter? First try it in an isolated copy with two companies and two authorized users. Compare the results of the same reads, cross-company changes and aborted writes under each viable design.

| Choice | Good fit | What you still own |
| --- | --- | --- |
| Keep the current layer | Existing policies and tests already enforce the required boundary | Add tests for uncovered paths. A query filter alone does not enforce a database boundary. |
| Manage PostgreSQL RLS directly | Custom policies or no new dependencies allowed | Bind the authorized tenant to transactions, audit roles, detect drift and verify cleanup on pooled connections |
| [Use only doctor in CI](./doctor.md) | Transactions already bind the tenant and the policies match the checked contract | Maintain a scoped inventory, seed two tenants, audit shared grants and test writes through the app |
| Evaluate Tenancy | Shared PostgreSQL tables with NestJS and Prisma, CI policy checks and repeated transaction binding | Authentication, membership, row ownership, role separation, migrations, raw queries, worker authorization and recovery |

For a separate database per customer, evaluate connection routing instead. For audit history alone, review the audit transaction. If a release conflicts with pinned peers, preserve strict resolution and compare other solutions.

## Run the planner

The 0.18.0 CLI includes `plan` and `render`. Install it in a tools directory separate from the app. The planner reads the project offline and targets the exact CLI version. The [starter snapshot](./release.json) describes the package installed by that example, which can lag the CLI.

```sh
tools=$(mktemp -d)
npm install --prefix "$tools" --save-exact --strict-peer-deps @nestarc/tenancy@0.18.0
"$tools/node_modules/.bin/tenancy" plan --project /path/to/app --json
```

Expect `review` (exit 12) when evidence is missing. Read `issues` and confirm each input with the host. If the app already locks 0.18.0, check the official release and get its digest separately with `npm view @nestarc/tenancy@0.18.0 dist.integrity`. Set `releaseIntegrity` to that full value. Do not copy the digest from the lockfile being assessed.

To try the full path on a fresh starter from this repository, review the [starter snapshot](./release.json) against npm first. The example passes its digest only when the starter and target versions match.

```sh
npm ci
npm run build
demo=$(mktemp -d)
npm run starter -- "$demo/api"
node -e 'const c=require("./adoption/example.json"), s=require("./adoption/release.json"); if(s.version===require("./package.json").version)c.releaseIntegrity=s.integrity; console.log(JSON.stringify(c))' > "$demo/api/tenancy.adoption.json"
node dist/cli/index.js plan --project "$demo/api" --config tenancy.adoption.json --target 0.18.0 --json
node dist/cli/index.js render --project "$demo/api" --config tenancy.adoption.json --json
```
The example describes a trial of **new** generated policies for the starter schema. The starter has separate handwritten demo SQL. Keep the two SQL setups in separate databases. Never copy sample attestations unchanged into a real project.

### Inputs and limits

The planner reads a single npm app's `package.json`, npm v3 `package-lock.json`, NestJS 12 `tsconfig.json` and one `schema.prisma` at the root or in `prisma/`. Select the application root explicitly. Provide a project-relative JSON config when facts are known. Config files are never auto-loaded. No application code, Prisma config, package lifecycle script, environment file, live DB or registry is queried by `plan` or `render`. Confirm dynamic settings and effective versions separately. A static plan cannot certify an app, an arbitrary npm lock or an applied database.

Use [example.json](./example.json) as a field reference. Use `schemaVersion: 1`. Omit unknown facts. The CLI rejects unknown fields, invalid types, duplicates and unsupported targets. All model names refer to Prisma models, including where the database table uses a different name.

| Field | Meaning |
| --- | --- |
| `goal`, `architecture` | `db-isolation` or `audit`, and `shared-postgres-prisma` or `database-per-tenant` |
| `existingProof` | `complete` if existing controls already pass the acceptance tests, otherwise `incomplete` after identifying a gap |
| `release` | `reviewed` after checking support and exact artifact, `unresolved` or `preview` otherwise. The CLI makes no network requests. |
| `releaseIntegrity` | Reviewed npm SHA-512 integrity string. If the app already locks the target version, a missing pin or mismatch results in `ARTIFACT_UNVERIFIED`. |
| `node` | Optional exact target runtime. Defaults to the Node process running the planner. Check other deployed processes separately. |
| `dependencies`, `migration` | `allowed` or `forbidden` for each change. A plan does not authorize either change. |
| `membership`, `role` | `verified` or `unknown` for server-side membership. `restricted` means a non-owner runtime role without superuser or BYPASSRLS. Use `owner`, `superuser` or `bypassrls` for known blockers. |
| `transactions`, `worker` | `none`, `explicit` or `legacy` after reviewing transaction calls and shared options. Set the boolean `worker` when you know whether background processing is present. |
| `policy` | `new` for a reviewed migration path. `verified` requires a previously reviewed `tenancy-setup.sql` in sync with the schema, shared list and setting key. Live DB tests are still required. |
| `sharedModels` | Explicit exceptions, including an empty list when all models are scoped. No missing column is assumed shared. |
| `readOnlySharedModels` | Optional distinct subset of `sharedModels` for [SELECT-only grants](#read-only-shared-tables). Omitting it retains writable shared grants when rendering older configurations. |
| `backfillModels` | Only list models missing `tenant_id` after an owner has reviewed the mapping for existing rows. A candidate with backfill requires schema work before rendering. |
| `setup` | Required for `render`. Explicit `extractor`, `tenantFormat`, `dbSettingKey` and boolean `autoInject`. Use `UUID` or `Custom` with `customRegex`. Review custom patterns before use. |

The extractor choices are `Header (X-Tenant-Id)`, `Subdomain (tenant1.app.com)`, `JWT Claim`, `Path Parameter` and `Composite`. Register authentication before tenant middleware. Verify any JWT in the host. The template checks the requested tenant against `request.user.allowedTenantIds`. Adjust the template for the app's actual membership source.

### Interpret the result

Validate the [plan JSON](./plan.schema.json), requested target and process exit code together. Help text from older releases can exit successfully. Output with `--json` is one document. The scope is `project` and `integration` is always `not_run`.

| Exit | Decision | Next action |
| ---: | --- | --- |
| 0 | `candidate` | Compare migration, new code, rollback and tests. Trial the selected approach in isolation. |
| 10 | `skip` | Reuse proven existing controls or choose the appropriate boundary. |
| 11 | `blocked` | Resolve the exact conflict or choose another option. Keep strict peers. |
| 12 | `review` | Supply missing evidence, correct ambiguous inputs or review unsupported layouts manually. |
| 2 | Input error | Fix the options or files. `nestarc.adoption-error` is separate from a plan. |

Explicitly out-of-scope goals take precedence. For viable goals, blocking findings take precedence over unknowns and both are retained. `changes` describes schema, policies and backfill independently. `requiredTests` is the acceptance checklist for a candidate. Version checks include installed optional peers and reverse peers, including the 0.18.0 exclusions documented in the [migration guide](https://nestarc.dev/packages/tenancy/migration#check-optional-integrations). If automatic transaction detection was enabled, move to explicit helpers while still on 0.16.7.

## Read-only shared tables

For a Prisma model `Country` mapped to `public.countries`, include both fields in the [render configuration](./example.json).

```json
{
  "sharedModels": ["Country"],
  "readOnlySharedModels": ["Country"]
}
```

`init` preselects each shared model for read-only access. Deselect a model only if the application needs to insert, update and delete its rows. `render` uses the explicit configuration. Both produce the following block for read-only access.

```sql
-- Country (shared model, read-only)
-- SELECT does not revoke existing permissions. Review effective privileges separately.
GRANT SELECT ON "public"."countries" TO app_user;
```

`tenancy check` requires the matching model, physical table and role. The read-only marker rejects added write privileges. A legacy `-- Country (shared model)` accepts a reviewed SELECT-only edit or its original CRUD grant. Use the new marker or review a pinned configuration with `plan` to detect later widening. Tenant-scoped tables still require policies and their usual grants. The npm 0.17.0 validator can report missing RLS for the legacy read-only edit. Keep the restricted grant and review that SQL separately on that version.

Review [effective PostgreSQL privileges](https://www.postgresql.org/docs/16/sql-grant.html) after applying a migration. Existing grants, role membership and `PUBLIC` can still allow writes. A read-only shared model suppresses blanket sequence grants for its schema. Grant access to individual sequences needed by writable tables in a separate reviewed migration. Review prior sequence grants too. `check` compares files and cannot confirm live privileges.

## Preview and verify

`render` reads a schema and explicit setup choices. It returns a `nestarc.tenancy-preview` with `applied: false` and `files` keyed by `tenancy-setup.sql` and `tenancy.module-setup.ts`. It performs a static SQL comparison. It cannot authorize a migration. The generated SQL uses the example role `app_user`. Review every grant, shared model, existing policy and table owner. Scope the role to the intended database. Keep migration credentials separate from the runtime connection.

Run `npm run test:plans` to exercise 24 synthetic projects through the actual CLI offline. It validates the JSON contract, compares exit codes and checks input bytes before and after every command. For a complete trial, use Docker Compose or set `TENANCY_PG_BIN` to the absolute bin directory of a local PostgreSQL installation with `initdb` and `pg_ctl`. Run as an ordinary user. A dedicated temporary cluster and temporary starter are created and removed by the runner. It accepts no database URL.

```sh
npm run test:adoption -- --report /path/to/new-report.json
```

The test installs the starter's exact published release with strict peers, compiles the application, checks policy drift with both CLIs, applies the **newly rendered** SQL only to the disposable instance, rejects an empty probe, seeds two tenants, checks the actual runtime role and exercises HTTP. It sets `worker: true` for this trial to verify concurrent worker access and permission revocation on retry, in addition to denied writes, rollback and connection reuse. The report covers this fixture only. Run the same tests on the consuming app, including any workers, raw SQL and custom cache paths. Use the [agent guide](https://nestarc.dev/packages/tenancy/agent-guide) for host-specific requirements.

If a trial fails, discard its isolated changes. For an existing deployment, suspend affected work, restore a compatible build, lockfile and configuration together, review database recovery independently and repeat the isolation tests. Preserve enforced policies and ownership mappings.
