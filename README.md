# @nestarc/tenancy

[![npm version](https://img.shields.io/npm/v/@nestarc/tenancy.svg)](https://www.npmjs.com/package/@nestarc/tenancy)
[![npm downloads](https://img.shields.io/npm/dm/@nestarc/tenancy.svg)](https://www.npmjs.com/package/@nestarc/tenancy)
[![CI](https://github.com/nestarc/nestjs-tenancy/actions/workflows/ci.yml/badge.svg)](https://github.com/nestarc/nestjs-tenancy/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Docs](https://img.shields.io/badge/docs-nestarc.dev-blue.svg)](https://nestarc.dev/packages/tenancy/)

**Prisma RLS for NestJS and PostgreSQL.** What happens if you leave the tenant filter out of `findMany()`?

Already handle tenant transactions? [Run a standalone Postgres RLS check in CI](./adoption/doctor.md).
Install `@nestarc/tenancy@0.18.0` as a development dependency. Use
`tenancy doctor --manifest=doctor.json --active --json` to check two tenants
across [multiple tables](./adoption/doctor.json). Keep your existing app code.

[![The same GET /projects returns only Alice's project for Alice and Bob's project for Bob. NestJS returns 403 when Alice requests Bob's tenant.](./assets/tenancy-demo.gif)](#quick-start)

Alice and Bob run [the same query](./examples/quickstart/app.ts). Each sees only their own tenant's rows.

The NestJS app [checks tenant membership](./examples/quickstart/auth.ts) before the query runs. `@nestarc/tenancy` sets the authorized tenant on the Prisma transaction, and [PostgreSQL row-level security (RLS)](./examples/quickstart/setup.sql) filters the rows.

**Choosing an approach?** [Compare existing controls, direct RLS and Tenancy](./adoption/README.md).
Check for missing policies in CI and test two tenants with the application's
database role. Keep an existing implementation that passes the same tests.

**New in 0.18.0.** [Discover tenant tables from Prisma](./adoption/doctor.md#derive-the-inventory-from-prisma)
or keep a reviewed manifest. [Read-only shared models](./adoption/README.md#read-only-shared-tables)
can keep SELECT-only grants. Use the [offline planner and setup preview](./adoption/README.md#run-the-planner)
to assess an app and preview SQL before changing files.

To upgrade from `^0.17.0`, [install 0.18.0 explicitly](#add-to-an-existing-app)
and review the lockfile. If you enabled `interactiveTransactionSupport`,
[migrate on 0.16.7](#migrating-transactions-to-0170) before upgrading.
[See release changes](./CHANGELOG.md#0180---2026-12-28) or [test a local build](#testing-a-local-package).
The [evaluation skill](./skills/evaluate-nestjs-multitenancy/SKILL.md)
also works without the planner.

**[Create a NestJS 12 starter](#standalone-starter)** · [Run the repository demo](#quick-start) · [Add to an existing app](#add-to-an-existing-app) · [Requirements](#requirements) · [Benchmarks](#performance) · [API reference](#usage-reference) · [Docs](https://nestarc.dev/packages/tenancy/)

## Standalone starter

Create an independent NestJS 12 app using [`@nestarc/tenancy@0.18.0` from npm](./examples/starter/package.json), Prisma 7 and PostgreSQL 16. Use [a supported Node.js version](#requirements), npm and Docker Compose. The generator runs without installing this repository's dependencies. The `v0.18.0` tag pins the previous 0.17.0 release for upgrade testing. Use the current `main` branch for the 0.18.0 starter.

```sh
git clone --depth 1 https://github.com/nestarc/nestjs-tenancy.git
cd nestjs-tenancy
npm run starter -- ../my-tenancy-api
cd ../my-tenancy-api
npm ci
npm start
```

Startup checks the three requests below and leaves the API running on `127.0.0.1:3000`. Press Ctrl+C to discard the temporary database. Run `npm test` in the generated folder to check reads, writes and rollback with both transaction helpers. The [starter walkthrough](./examples/starter/README.md) explains the demo credentials and what to replace in your app.

## Quick Start

You'll need [Node.js](#requirements) (`^22.23.4` or `^24.22.1`), npm, and Docker Compose. The [example](./examples/quickstart/README.md) starts a disposable PostgreSQL database on port `5434` and serves the API on port `3000`.

**1. Start the app** in a terminal. If you use nvm, run `nvm install` and `nvm use` after entering the repository, before `npm ci`.

```bash
git clone https://github.com/nestarc/nestjs-tenancy.git
cd nestjs-tenancy
npm ci
npm run example:quickstart:setup
npm run example:quickstart:start
```

**2. Compare three requests** in a second terminal (Bash or Zsh). The demo database contains two projects, one per tenant.

```bash
tenant_a=11111111-1111-4111-8111-111111111111
tenant_b=22222222-2222-4222-8222-222222222222

list_projects() {
  curl -sS -w '\nHTTP %{http_code}\n' http://127.0.0.1:3000/projects \
    -H "Authorization: Bearer demo-$1" \
    -H "X-Tenant-Id: $2"
}

list_projects alice "$tenant_a"  # 200  Alice project
list_projects bob   "$tenant_b"  # 200  Bob project
list_projects alice "$tenant_b"  # 403  Forbidden
```

The first two requests each return one row. Repeat Alice's first request with Bob's tenant ID and NestJS returns `403` before Prisma runs. Missing or invalid credentials return `401`.

If this example helped you test tenant isolation, **[star the repository](https://github.com/nestarc/nestjs-tenancy)** to find it again.

Stop the server with Ctrl+C. From the repository root, remove the demo database with `docker compose -f examples/quickstart/compose.yaml -p tenancy-quickstart down --volumes`. See the [walkthrough](./examples/quickstart/README.md) for write requests and cleanup details.

**Before using this in your app**, replace the demo tokens with your own authentication and verify membership for every selected tenant. Register authentication with `app.use(...)` before Nest initialization so `onTenantResolved` receives the verified principal. Importing an auth module first does not ensure that order. [Authentication and adapter guide](https://nestarc.dev/packages/tenancy/extractors#authentication-before-tenant-extraction)

<details>
<summary>Verify the example or reproduce a specific release</summary>

The commands above use the default branch. To reproduce an installed release, run `npm ls @nestarc/tenancy` in your app, then clone the matching tag (for example, `git clone --branch v0.16.7 https://github.com/nestarc/nestjs-tenancy.git`). The repository enforces its Node.js range through `.npmrc`.

Verify the example and documentation:

```bash
npm run test:docs
npm run test:docs:e2e
```

The first command checks documentation links, types, and HTTP contracts; the second verifies tenant isolation against the example's disposable PostgreSQL database. See the [example verification notes](./examples/quickstart/README.md#verification) for the exact checks and prerequisites.

</details>

<a id="installation"></a>

## Add to an existing app

Tenancy works with your existing authentication and authorization code.
**No other Nestarc package is required.** The installation commands below
use the published npm package. Check the version with `npm ls @nestarc/tenancy`.

| Entry point | What to install |
| --- | --- |
| `@nestarc/tenancy` and `@nestarc/tenancy/testing` | Since 0.17.0, cache, event and OpenTelemetry peers are optional even with `skipLibCheck: false`. On 0.16.7, keep `@opentelemetry/api@1.9.1` installed when checking library declarations. |
| `@nestarc/tenancy/cache` | Install `@nestjs/cache-manager` and `cache-manager` versions compatible with your [NestJS version](#nestjs-12-compatibility). |

Using HttpOnly sessions? Follow the [session cookie example](https://nestarc.dev/packages/tenancy/extractors#session-cookie-and-tenant-selection) to verify membership before resolving the tenant.

If your NestJS app already uses a supported Prisma 6 or 7 client with PostgreSQL, add tenancy and check the versions resolved in your app:

```bash
npm install --save-exact --strict-peer-deps @nestarc/tenancy@0.18.0
npm ls @nestarc/tenancy @nestjs/core @prisma/client prisma
```

For a NestJS app adopting Prisma for the first time, install tenancy together with the Prisma 7.10.1 versions used by the runnable example:

```bash
npm install --save-exact @nestarc/tenancy @prisma/client@7.10.1 @prisma/adapter-pg@7.10.1
npm install --save-dev --save-exact prisma@7.10.1
npm install pg dotenv
```

1. Add a required tenant column to each tenant-scoped model. From the directory containing `schema.prisma` or `prisma/schema.prisma`, run [`npx @nestarc/tenancy init`](https://nestarc.dev/packages/tenancy/cli) in an interactive terminal. Review both outputs, `tenancy-setup.sql` and `tenancy.module-setup.ts`. Run `npx @nestarc/tenancy check` against that SQL before applying it with the provisioning role. Use a non-owner application role without `SUPERUSER` or `BYPASSRLS` privileges at runtime.
2. Register verified authentication before Nest initialization. Register `TenancyModule.forRoot({ tenantExtractor: 'X-Tenant-Id', onTenantResolved: ... })`, with a hook that checks the principal's tenant membership. HTTP identifiers use UUID-like validation by default; [slug identifiers require a validator](https://nestarc.dev/packages/tenancy/extractors#path-parameter).
3. Apply `createPrismaTenancyExtension(tenancyService)` to the Prisma client and expose that extended client through your application provider. Keep the raw client private. See [Prisma configuration](https://nestarc.dev/packages/tenancy/installation).
4. Use the extended client for ordinary model queries. For interactive transactions or raw SQL, [choose the helper that matches the transaction owner](#migrating-transactions-to-0170). Run all statements on the supplied `tx` and set required tenant fields explicitly.
5. After applying the reviewed SQL, run `doctor` with the runtime application role to inspect the live database. Add `--active` to check row visibility for two tenants and context cleanup after commit and rollback. Set `DATABASE_URL` to the runtime role's connection URL and supply the fully qualified table, role name and two distinct tenant IDs that each have rows. For the seeded quickstart, the command is

   ```sh
   npx @nestarc/tenancy doctor --table=public.projects --role=quickstart_app --active \
     --tenant-a=11111111-1111-4111-8111-111111111111 \
     --tenant-b=22222222-2222-4222-8222-222222222222
   ```

   If you configured a custom setting key, pass the same `--db-setting-key` to `check` and `doctor`. For a custom tenant column, also pass `--tenant-column` to `doctor`. [CLI guide](https://nestarc.dev/packages/tenancy/cli)

### Migrating transactions to 0.17.0

**Both helpers are available in 0.16.7.** Search the application and shared
configuration for `interactiveTransactionSupport` and review each call to
`$transaction`. Replace automatic detection before installing 0.17.0.
Deleting `true` alone leaves the old interactive transaction without automatic
tenant setup.

| Existing use | Change while still on 0.16.7 |
| --- | --- |
| Ordinary model queries | Keep `createPrismaTenancyExtension(service)`. Delete an explicit `interactiveTransactionSupport: false`. |
| Tenancy should open a new transaction | Replace `scoped.$transaction(work)` with `tenancyTransaction(base, service, work, options)`. |
| Your application opens the transaction | Use `base.$transaction(tenancyTransactionCallback(service, work), options)`. The owner controls commit, rollback, timeout and isolation. |
| The owner already supplied a transaction client | Call `await tenancyTransactionCallback(service, work)(tx)` on that client. Do not open a nested transaction. |

Here `base` is the private Prisma client **before** applying the tenancy
extension. This example uses the quickstart's `Project` model. Choose one
of the two return paths for your service. Authorize the tenant before the
call and keep it fixed until the transaction finishes.

```ts
import {
  tenancyTransaction, tenancyTransactionCallback, type TenancyService,
} from '@nestarc/tenancy';
import type { Prisma, PrismaClient } from './generated/client';

export function createProject(
  base: PrismaClient, service: TenancyService, name: string, owner: 'tenancy' | 'app',
) {
  const work = async (tx: Prisma.TransactionClient) => {
    const project = await tx.project.create({
      data: { name, tenant_id: service.getCurrentTenantOrThrow() },
    });
    return tx.project.findUniqueOrThrow({ where: { id: project.id } });
  };
  const options = { timeout: 5000 };
  return owner === 'tenancy'
    ? tenancyTransaction(base, service, work, options)
    : base.$transaction(tenancyTransactionCallback(service, work), options);
}
```

Use only the supplied `tx` for model operations and parameterized raw SQL
inside the transaction. Both helpers require a tenant. The raw client does
not apply the extension's `autoInjectTenantId`, `sharedModels` or `failClosed`
options. Supply required tenant fields explicitly. The callback helper
rejects an existing binding to a different tenant before running work.

Remove the option from every configuration after migrating the calls.
In 0.17.0, TypeScript rejects both values in option literals. At runtime,
`true` throws when the extension is created and `false` is ignored.
No schema, RLS policy or RPC format change is required.

<a id="testing-the-0170-candidate"></a>

### Testing a local package

Start from a checkout containing the 0.18.0 changes. These commands build
one local package and check the same file across all supported combinations.
They do not publish anything.

```sh
npm ci
npm pack
npm run test:package -- --tarball ./nestarc-tenancy-0.18.0.tgz
npm run test:compat -- --tarball ./nestarc-tenancy-0.18.0.tgz
```

In a disposable copy of the [starter](#standalone-starter), save the
published manifest and lockfile together. For a 0.16.7 upgrade rehearsal,
use the starter at tag `v0.17.0`, whose original lockfile still pins 0.16.7.
Run the following commands in
one shell with Docker running. Replace the sample path with the absolute
path to the tarball you just built.

```sh
backup=$(mktemp -d)
cp package.json package-lock.json "$backup/"
npm ci --strict-peer-deps
npm test

npm install --save-exact --strict-peer-deps /path/to/nestarc-tenancy-0.18.0.tgz
npm ls @nestarc/tenancy
npm test
```

The starter expects Alice and Bob to see only their own projects, Alice's
request for Bob's tenant to return `403`, and a rolled-back write to disappear.
To verify rollback, restore both files in the same shell and rerun the test.

```sh
cp "$backup/package.json" "$backup/package-lock.json" .
npm ci --strict-peer-deps
npm ls @nestarc/tenancy
npm test
```

For a deployed application, restore the previous working build and lockfile
together. Keep the explicit transaction calls.

### Transaction wrappers

If the owner wraps Prisma's transaction client, forward the numeric row count
from `$executeRaw` to `tenancyTransactionCallback()`.

| Result from `$executeRaw` | What the transaction owner sees |
| --- | --- |
| Number `1` | Tenant binding succeeded. The helper runs the business callback on that transaction. |
| Number `0` | The transaction is already bound to another tenant. The helper rejects before running the callback. |
| Any other value, including `undefined` or the string `"1"` | The helper rejects with `Invalid tenant binding row count`. Check the wrapper's return value. |
| Rejected promise | The original database error reaches the owner. |

### Tenant-scoping an audit transaction

**Optional integration for 0.16.x.** We verified this example with Tenancy
0.16.7, audit-log 0.7.0 and soft-delete 0.7.5. Both `@nestarc/soft-delete`
0.7.5 and 0.7.6 exclude both Tenancy 0.17.0 and 0.18.0 from their peer range. Check
`npm ls @nestarc/tenancy @nestarc/soft-delete` before upgrading. If you use
that combination, wait for a compatible version and keep strict peer checks
enabled. Standalone apps can use the [Prisma example](#migrating-transactions-to-0170).

<details>
<summary>Show the audit and soft-delete example for Tenancy 0.16.7</summary>

Pass `tenancyTransactionCallback()` directly to
`withAuditTransaction()` when `@nestarc/audit-log` owns the transaction. Build
a dedicated client from the same base Prisma client with the audit extension
first and the soft-delete extension second. Keep the per-query tenancy extension
on the separate client used for ordinary queries.

```ts
import { tenancyTransactionCallback } from '@nestarc/tenancy';
import { createAuditExtension, type AuditTransactionMethods } from '@nestarc/audit-log';
import { createPrismaSoftDeleteExtension } from '@nestarc/soft-delete';
import { Prisma } from './generated/prisma/client';

const trackedModels = ['Invoice'];
const client = basePrisma
  .$extends(createAuditExtension({
    trackedModels, consistency: 'atomic-required', prismaModule: { Prisma },
    tenantRequired: true, tenantResolver: () => tenancy.getCurrentTenantOrThrow(),
  }))
  .$extends(createPrismaSoftDeleteExtension({
    softDeleteModels: trackedModels, auditLifecycle: 'atomic-required',
  }));

// The soft-delete extension preserves the audit method at runtime. Its
// published declarations do not carry that method through the second $extends.
const lifecycle = client as unknown as Pick<
  AuditTransactionMethods<Prisma.TransactionClient>, 'withAuditTransaction'
>;

// Inside the authenticated request's authorized tenant context.
await lifecycle.withAuditTransaction(tenancyTransactionCallback(
  tenancy,
  async (tx: Prisma.TransactionClient) => tx.invoice.delete({ where: { id: invoiceId } }),
));
```

The example assumes an `Invoice` model with a soft-delete field, an installed
audit table, and RLS policies enforced for the application role. Configure
`databaseMapping` on the audit extension for mapped models or columns.
For tenancy-owned transactions continue to use `tenancyTransaction()`.

To reproduce the optional check with Docker, pass a compatible tarball to
`node test/ecosystem/audit-lifecycle/run.mjs /path/to/nestarc-tenancy-0.16.7.tgz`
from the checkout. Keep strict peer resolution enabled.

</details>

### Tenant-scoping a background task

In 0.18.0, register `TenancyModule.forRoot()` or `TenancyModule.forRootAsync()`
once. Workers in other modules can inject both `TenancyContext` and
`TenancyService`. Version 0.16.7 exports the class from the package but
does not expose its Nest provider to other modules.

Have the host recheck the principal's membership and permission for the task
before each attempt. Establish the authorized tenant with `context.run(tenantId, callback)`
using the injected `TenancyContext`. Treat the task's recorded tenant as an
independent value to compare. Never establish the context from a queue payload
or a tool argument.

```ts
import { TenancyService, tenancyTransactionCallback } from '@nestarc/tenancy';
import type { Prisma, PrismaClient } from './generated/client';

export async function runTask<T>(
  prisma: PrismaClient,
  service: TenancyService,
  taskTenant: string,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const authorized = service.getCurrentTenant();
  if (!authorized || service.isTenantBypassed() || authorized !== taskTenant) {
    throw new Error('Unauthorized worker context');
  }
  return prisma.$transaction(tenancyTransactionCallback(service, work));
}
```

Use a raw Prisma client and run every query on the supplied transaction.
If a lifecycle service owns the transaction, pass it the wrapped callback
instead of opening a second transaction. Await all work before leaving the
context. A rejected attempt must leave no committed business changes.

To reproduce the database test, set `TENANCY_TEST_DATABASE_URL` to a disposable
local PostgreSQL database named `tenancy_test` using its setup administrator,
then run `npm run test:compat:postgres` from the checkout. The test creates
and removes a random schema and a restricted login. Two concurrent workers
run under forced RLS. The test checks missing, mismatched and bypassed contexts,
conflicting transaction settings, rollback and reuse of both pool connections.

### Separating response caches during a rolling deployment

When two response schemas share a cache store, give each schema its own tenant
and shared prefixes. Add this provider to the module that provides
`TenantCacheInterceptor` and imports your configured Nest `CacheModule`.

```ts
import {
  TENANT_CACHE_INTERCEPTOR_OPTIONS,
  type TenantCacheInterceptorOptions,
} from '@nestarc/tenancy/cache';

const responseSchema = 'v2';
export const responseCacheOptions = {
  provide: TENANT_CACHE_INTERCEPTOR_OPTIONS,
  useValue: {
    tenantPrefix: `products-tenant-${responseSchema}`,
    sharedPrefix: `products-shared-${responseSchema}`,
  } satisfies TenantCacheInterceptorOptions,
};
```

Use the same prefixes on instances serving the same schema. During rollout,
`v1` and `v2` instances can serve the same route from separate cache entries,
including routes marked with `@SharedTenantCache()`. For personalized responses,
skip caching or include the verified user and relevant permissions in the base
cache key. [Cache guide](https://nestarc.dev/packages/tenancy/caching)

## How it works

In the Quick Start, the app checks whether the signed-in user belongs to the requested tenant. For an authorized read, the Prisma extension sets the tenant on the query's transaction, and PostgreSQL RLS filters the project rows. [Quick Start](./examples/quickstart/README.md)

```mermaid
flowchart TD
    accTitle: Tenant-scoped project read in the Quick Start
    accDescr: The app rejects a tenant membership mismatch with HTTP 403. For an authorized request, the Prisma extension binds the tenant and reads projects in one transaction. PostgreSQL returns rows for that tenant.
    request["GET /projects"] --> auth["App authenticates the user"]
    auth --> member{"AuthorizedTenantExtractor<br/>Is the user a member of the requested tenant?"}
    member -->|No| forbidden["403 Forbidden"]
    member -->|Yes| context["TenantMiddleware validates the tenant ID<br/>and establishes the AsyncLocalStorage context"]
    context --> guard["TenancyGuard requires a tenant context"]
    guard --> service["ProjectsService calls scoped.project.findMany()"]
    service --> extension["Prisma tenancy extension starts a batch transaction"]
    extension --> bind

    subgraph tx["PostgreSQL · quickstart_app · one transaction"]
        bind["set_config('app.current_tenant', tenantId, true)"]
        bind --> read["Read projects under the tenant RLS policy"]
    end
    read --> rows["Return matching project rows"]
```

<a id="features"></a>
<a id="api"></a>

## Usage reference

Guides live on the official site. Check each generated API reference's source release against the package version installed in your application.

| Task | Guide |
| --- | --- |
| <a id="tenant-extractors"></a><a id="lifecycle-hooks"></a><a id="tenant-id-forgery-prevention"></a>Header, subdomain, JWT, path, or fallback extraction; authentication; hooks | [HTTP configuration](https://nestarc.dev/packages/tenancy/extractors) |
| <a id="extension-options"></a><a id="interactive-transactions"></a><a id="programmatic-bypass"></a><a id="fail-closed-mode"></a>Model extension options, tenant injection, transactions, shared models, administration | [Prisma and transactions](https://nestarc.dev/packages/tenancy/installation) |
| <a id="tenancymodule"></a><a id="tenancyservice"></a><a id="currenttenant-decorator"></a><a id="bypasstenancy-decorator"></a><a id="error-responses"></a><a id="error-hierarchy"></a>`TenancyModule`, `TenancyService`, decorators, errors | [Core API reference](https://nestarc.dev/api/tenancy/) |
| <a id="testing-utilities"></a><a id="event-system"></a><a id="opentelemetry-integration"></a><a id="microservice-propagation"></a><a id="inbound-context-restoration-interceptor"></a><a id="non-http-missing-context-diagnostics"></a><a id="tenant-aware-caching"></a>Testing helpers, events, OpenTelemetry, HTTP/RPC propagation, caching | [Testing, events, and telemetry](https://nestarc.dev/packages/tenancy/testing); [RPC](https://nestarc.dev/packages/tenancy/microservice); [caching](https://nestarc.dev/packages/tenancy/caching) |
| <a id="cli"></a><a id="pgbouncer-support-contract"></a><a id="rls-operational-notes"></a>SQL policies, application role, schema migration, PgBouncer, CLI diagnostics | [Database operations](https://nestarc.dev/packages/tenancy/cli) |
| Deploying the security update: runtime, HTTP parser, and resource keys | [Upgrade and deployment sequence](https://nestarc.dev/packages/tenancy/migration#upgrade-to-0-16-2) |
| <a id="deprecation-policy"></a>Supported versions, deprecated APIs, and migrations | [Compatibility and migrations](https://nestarc.dev/packages/tenancy/migration) |
| Integrating the package with an AI coding agent | [Version-scoped agent usage guide](https://nestarc.dev/packages/tenancy/agent-guide) |
| Maintaining this repository and preparing a release | [Maintainer guide](https://github.com/nestarc/nestjs-tenancy/blob/main/AGENTS.md) |

<a id="security"></a>
<a id="security-considerations"></a>

## Important boundaries

- **Database configuration remains necessary.** Apply RLS to every tenant table and connect with the intended application role. RLS protects rows; it does not authorize caller-supplied tenant IDs or isolate CPU/IO, caches, search indexes, or jobs.
- **Fail-closed is enabled for model queries.** Missing context throws `TenancyContextRequiredError` unless explicitly bypassed at the client layer. `sharedModels` and `withoutTenant()` skip extension hooks; they do not disable database RLS or grant administrative access. [Details](https://nestarc.dev/packages/tenancy/installation#extension-options)
- **Raw SQL uses an explicit transaction.** `$queryRaw` and `$executeRaw` are outside the model extension. Open a transaction with `tenancyTransaction()`, or pass `tenancyTransactionCallback()` to the component that opens it. Run parameterized SQL on the callback client so it uses the same connection as the tenant setting.
- **Interactive transactions use the helper.** The default extension's batch transaction does not automatically work inside a Prisma interactive transaction. The helper's raw transaction client does not auto-inject tenant fields. [Transaction contract](https://nestarc.dev/packages/tenancy/installation#interactive-transactions)
- **RPC validation remains opt-in in 0.18.0.** Without `validateTenantId`, the Kafka, Bull and gRPC interceptor accepts nonempty tenant IDs. Configure the validator on each inbound interceptor to enforce your ID format. The host must authenticate the producer and authorize tenant access. WebSocket inbound enforcement is not provided. [RPC guide](https://nestarc.dev/packages/tenancy/microservice#inbound-context-restoration)
- **Diagnostics and events do not await asynchronous work.** Missing-context hooks and tenancy event listeners must return their asynchronous work's promise for rejection handling. Returned promise rejections and synchronous throws are logged; the missing-context policy still takes effect synchronously. Detached work remains the application's responsibility.
- **Adapter and pooler support has conditions.** Public structural request types do not prove every adapter hook works; review [HTTP prerequisites](https://nestarc.dev/packages/tenancy/installation#http-adapter-prerequisites). The pinned self-hosted PgBouncer transaction-mode matrix has a [specific contract](https://nestarc.dev/packages/tenancy/installation#pgbouncer-transaction-mode); managed poolers and Data Proxy require separate validation.

<a id="prerequisites"></a>
<a id="support-and-compatibility"></a>

## Requirements

| Dependency | 0.18.0 requirement |
| --- | --- |
| Node.js | `^22.23.4 \|\| ^24.22.1` |
| NestJS | 10, 11 or `^12.0.1` |
| Prisma | 6 or 7; the example uses Prisma 7 with `@prisma/adapter-pg` |
| Database | PostgreSQL with RLS enabled; use a supported, patched release |

[Supported releases and migration steps](https://nestarc.dev/packages/tenancy/migration) are documented separately; the [CI workflow](https://github.com/nestarc/nestjs-tenancy/blob/main/.github/workflows/ci.yml) defines the exact verification lanes. Security fixes cover the latest published minor line; see [SECURITY.md](./SECURITY.md).

The Node.js minimum is a **0.16.2 security change**.
Published `0.16.1` retains its original engine metadata, but applications using it should also
upgrade their Node runtime and HTTP parser dependencies. See the
[runtime and parser security guidance](https://nestarc.dev/packages/tenancy/migration#patch-the-runtime-and-http-parsers).

### NestJS 12 compatibility

Version 0.16.7 adds NestJS `^12.0.1` for both `@nestjs/common` and `@nestjs/core`.
Version 0.16.6 declares NestJS 10 and 11. For NestJS 12,
use TypeScript's `NodeNext` module and resolution settings. NestJS 12 ships
ES modules and the older `Node16` compiler mode rejects the CommonJS consumer's
type imports. The package keeps its existing CommonJS entry points.

`npm run test:compat` installs the local tarball with strict peer resolution,
checks declarations with TypeScript 5.9.3 and `skipLibCheck: false`, and exercises
worker injection with both module registration methods, concurrent tenant
contexts, cleanup after errors, the CLI and installed optional integrations.
Rows marked **Omitted** also omit OpenTelemetry. The other three install
`@opentelemetry/api@1.9.1`. Run `npm run test:package` to check the minimal
installation, emitted consumer declarations and compatibility with the
OpenTelemetry span type.

| NestJS | Prisma client | TypeScript mode | Cache and event packages |
| --- | --- | --- | --- |
| 10.4.22 | 6.19.3 | Node16 | Both Nest integrations at 2.0.0, cache-manager 5.0.0 |
| 10.4.22 | 7.10.1 | Node16 | Omitted |
| 11.2.1 | 6.19.3 | Node16 | Omitted |
| 11.2.1 | 7.10.1 | Node16 | @nestjs/cache-manager 3.1.3, @nestjs/event-emitter 3.1.0, cache-manager 7.2.8 |
| 12.0.1 | 6.19.3 | NodeNext | Omitted |
| 12.7.2 | 7.10.1 | NodeNext | @nestjs/cache-manager 12.0.5, @nestjs/event-emitter 12.0.3, cache-manager 7.2.8 |

The six lanes use a simulated transaction client. The separate [worker test](#tenant-scoping-a-background-task)
uses a generated Prisma 7 client and PostgreSQL with the last combination.

<a id="performance"></a>

## Benchmarks

How much latency does the Prisma extension add if your app already uses PostgreSQL RLS? We compared the default 0.16.6 extension with a hand-written Prisma transaction that sets the tenant with `set_config()` and issues the same read. Both paths use the same application role, connection pool, and active tenant context. Timings include the database round trips and the time Prisma takes to return the rows.

| Prisma read | Manual mean | Extension mean | Mean difference | Manual p95 | Extension p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Primary key, 1 row (`findUnique`) | 2.161 ms | 2.183 ms | +0.022 ms (+1.01%) | 3.275 ms | 3.355 ms |
| Tenant list, 402 rows (`findMany`) | 2.691 ms | 2.840 ms | +0.149 ms (+5.55%) | 4.084 ms | 4.601 ms |

The list took longer with the extension in all four runs, by **0.122–0.208 ms** on average. The primary-key difference ranged from **−0.021 to +0.059 ms** across runs, so its direction varied. For teams moving from application-level tenant filters to database-enforced isolation, a separate reference query returned the same 402 rows in **1.155 ms** on average. That query used an admin role with an explicit tenant filter and bypassed RLS. The 2.840 ms extension timing includes the transaction and tenant binding needed by the application role.

| Measurement environment | Configuration |
| --- | --- |
| Source | 2026-12-08, local 0.16.6 release candidate based on `c6283f5`, with uncommitted changes. All four reports have identical source hashes. |
| Host and database | Apple M1 Pro (10 cores, 16 GiB), macOS 27.2.1 arm64. Node ran on the host and connected over loopback to PostgreSQL 16.15 in Docker. |
| Client | Node.js 24.22.1, Prisma Client and `@prisma/adapter-pg` 7.10.1 |
| Data | 1,005 users across 3 tenants. The same tenant's 402 rows and the same primary key were used in every run. |
| Sampling | 4 fresh Node processes, run sequentially. Each path had 50 warmup calls and 500 timed calls per process. The two paths alternated order, with one query in flight. Mean and nearest-rank p95 use all 2,000 timed calls per path. |

Use these figures to budget for warm, sequential reads. HTTP request handling, writes, and connection-pool contention under concurrent load require separate measurements. The reports include every timed call and the source hashes. [Reproduction steps](./benchmarks/README.md) · [Run 1](./benchmarks/results/0.16.6/run-1.json) · [Run 2](./benchmarks/results/0.16.6/run-2.json) · [Run 3](./benchmarks/results/0.16.6/run-3.json) · [Run 4](./benchmarks/results/0.16.6/run-4.json)

## Changes in 0.17.0

- [Switch to explicit transactions](#migrating-transactions-to-0170). Automatic
  interactive transaction detection and its private Prisma hooks are removed.
- Inject `TenancyContext` from other Nest modules and compile the root and testing
  exports without OpenTelemetry. [Release changes](./CHANGELOG.md#0170---2026-12-26)

## Changes in 0.16.7

- NestJS 12 applications can use the [public types and optional integrations](#nestjs-12-compatibility) with TypeScript NodeNext. NestJS 10 and 11 remain supported.
- The [background task example](#tenant-scoping-a-background-task) shows how to check the authorized tenant before binding an existing Prisma transaction.

[0.16.7 changelog](./CHANGELOG.md#0167---2026-12-18)

## Changes in 0.16.6

- **CI upgrade from 0.16.5.** Both `tenancy init` and `tenancy init --dry-run` exit with code 1 when standard input is not a terminal. Generate and review `tenancy-setup.sql` interactively. In CI, run `npx @nestarc/tenancy check` from the project directory to compare that file with the Prisma schema. [Setup and live database checks](#add-to-an-existing-app)
- **Generated HTTP setup.** Every extractor example checks the authenticated user's membership in the selected tenant. Register authentication before Nest initializes. For the JWT extractor, authenticate the same token the extractor reads. [HTTP configuration](https://nestarc.dev/packages/tenancy/extractors)
- **Prisma transaction wrappers.** If `tenancyTransactionCallback()` reports `Invalid tenant binding row count`, check that the wrapper returns the numeric result from Prisma's `$executeRaw`. [Binding results](#transaction-wrappers) · [Audit transaction example](#tenant-scoping-an-audit-transaction)

<a id="changes-in-0165"></a>
<a id="changes-in-0164"></a>

[0.16.6 changelog](./CHANGELOG.md#0166---2026-12-08) · [Candidate test results](./CHANGELOG.md#candidate-verification) · [0.16.5 changes](./CHANGELOG.md#0165---2026-11-26) · [0.16.4 changes](./CHANGELOG.md#0164---2026-11-14)

[Official docs](https://nestarc.dev/packages/tenancy/) · [Migration guide](https://nestarc.dev/packages/tenancy/migration) · [AI agent guide](https://nestarc.dev/packages/tenancy/agent-guide) · [Changelog](./CHANGELOG.md)

## License

MIT
