---
name: evaluate-nestjs-multitenancy
description: Evaluate Prisma RLS, Postgres tenant isolation, CI policy drift and two-tenant checks in NestJS. Compare existing controls, direct row-level security, standalone doctor and @nestarc/tenancy runtime integration.
---

# Evaluate tenant isolation

Determine which boundary the app needs. For separate databases, review routing and authorization. For a shared database, decide whether a missing Prisma filter must still leave another organization's rows inaccessible. Preserve existing controls that already pass the required tests.

## Compare before changing the app

- For an existing transaction layer, evaluate the [standalone doctor](../../adoption/doctor.md) as a pinned development dependency. Check the expected policy expressions, role, indexes and privileges first. The [sample manifest](../../adoption/doctor.json) lists physical tenant tables. With `--from-prisma` in 0.18.0, identify shared Prisma models explicitly. Keep application runtime adoption and diagnostic use separate in your decision.
- For reference tables like `Country`, preserve read-only grants. The 0.17.0 static check may flag the shared `SELECT` edit. In 0.18.0 pin [read-only shared models](../../adoption/README.md#read-only-shared-tables). Never add write privileges to satisfy a check.

- Identify the selected app, database provider, exact locked versions and existing policy files. Distinguish a new install from an upgrade. Check both the candidate's peers and other installed packages' peer ranges for it. A single npm version range cannot establish runtime behavior.
- Compare maintaining the current code, owning PostgreSQL row-level security (RLS) and transaction binding directly, and using Tenancy to bind Prisma operations and detect policy drift. List affected models, transaction owners, raw queries, worker retries, new migrations and remaining application responsibilities for each viable option.
- Use the [versioned migration and compatibility guide](https://nestarc.dev/packages/tenancy/migration#check-optional-integrations). Tenancy 0.18.0 conflicts with Soft-delete 0.7.5/0.7.6 and Inbox 0.2.0. Keep strict peer checks. If automatic transaction detection is enabled, migrate to explicit helpers on 0.16.7 before upgrading.
- With the pinned 0.18.0 CLI, run `tenancy plan --project <app> --json`. Supply `--config <relative.json>` only for facts confirmed by the host. Check the JSON kind `nestarc.adoption-plan`, schema version 1, package, target version, scope `project` and process status together. If the target is installed, supply `releaseIntegrity` from independently reviewed npm metadata. Older CLIs can return help with status 0 for unsupported commands.
- Treat `candidate` (0) as permission to compare feasibility only. Keep a suitable existing solution on `skip` (10), stop the incompatible path on `blocked` (11), resolve missing facts on `review` (12), and report malformed inputs on error (2). A correct conclusion can be to add no dependency.

## If integration is in scope

Verify the authenticated principal's membership before selecting the tenant. A header alone cannot authorize access. Use separate migration and restricted non-owner runtime roles. Keep the raw client private. Run all work inside the supplied transaction and recheck authority on each worker attempt. Consult the [consumer guide](https://nestarc.dev/packages/tenancy/agent-guide) for the precise release.

Review generated files before use. In 0.18.0, `render` can preview files without a TTY. Both `init` and `init --dry-run` require a terminal. Do not classify an unmapped tenant field as shared by default. Confirm ownership of existing rows before a backfill.

Use a disposable environment to verify with the same acceptance criteria for every solution.

1. Compare normal CI, a missing policy on a new scoped table and the corrected policy. For Tenancy use `check` against the reviewed SQL.
2. Seed both organizations on each table. Confirm authorized reads succeed, context-free access fails closed, and no rows cross tenants. For Tenancy use the runtime role with `doctor --active --json`. An empty probe is inconclusive.
3. Test normal writes, cross-tenant changes, failed transactions and connection reuse separately. Include raw queries and revoked permissions on retries where relevant. A read-only probe cannot prove write safety.

Report the decision, alternatives, exact versions, tests run, untested paths and rollback plan. Restore compatible app code, lockfile and configuration together. Review database recovery separately and recheck isolation before resuming traffic.
