# Security Policy

## Supported Versions

`@nestarc/tenancy` is pre-1.0. Security fixes are provided for the latest
published minor release line only; publishing a new minor normally ends
security support for the previous minor. Always use the newest patch in the
supported line.

| Package release line  | Security fixes     |
|-----------------------|--------------------|
| 0.18.x                | ✅                 |
| 0.17.x and earlier    | ❌ Upgrade to 0.18.x |

0.18.0 retains the runtime requirements of 0.17.0 and 0.16.7.
Check [optional integrations](https://nestarc.dev/packages/tenancy/migration#check-optional-integrations)
and [migrate transactions](./README.md#migrating-transactions-to-0170)
on 0.16.7 before upgrading.

Package security support and upstream runtime maintenance are separate.
Versions `0.16.2` and later in `0.16.x` require `^22.23.4 || ^24.22.1`. CI and release source gates
target exact Node.js 22.23.4, the current
Node.js 22 release, and the current Node.js 24 release. Published `0.16.1`
retains its original `^22.13.0 || ^24.0.0` metadata. Upgrade the actual runtime
even when installing that published artifact. Older 0.15.x artifacts retain
their published Node.js >= 20.19.0 metadata, but Node.js 20 is upstream EOL and is not supported
by 0.16.x. Node.js 26 support is not declared. See the README's
[support and compatibility](./README.md#support-and-compatibility) section for
the declared NestJS and Prisma ranges, the exact strict-consumer combinations,
and the separate database behavior lanes exercised by CI.

The new minimum includes the Node.js fix for the Brotli decoder vulnerability
[CVE-2026-111497](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases),
also called HTTP2Shell. Untrusted Brotli decompression can be reached without
HTTP/2. `npm audit` and package updates do not patch the Node binary. Consuming
applications must also update their own HTTP parser graph; see
[runtime and HTTP parser security](https://nestarc.dev/packages/tenancy/migration#patch-the-runtime-and-http-parsers).

## Reporting a Vulnerability

If you discover a security vulnerability in `@nestarc/tenancy`, please report it responsibly:

1. **Do not** open a public GitHub issue, discussion, or pull request.
2. Email [security@nestarc.dev](mailto:security@nestarc.dev), the currently
   supported private intake channel.
3. Include a description, minimal reproduction steps, affected versions, and
   potential impact. Do not include production credentials or customer data.

We aim to acknowledge receipt within 48 hours and to release a fix within 7
days for critical issues. Remediation and coordinated disclosure timing can
vary with impact, complexity, and downstream coordination; if the target cannot
be met, we will provide a status update and the next expected milestone.

## Security Design

This library handles tenant isolation at the database level via PostgreSQL Row Level Security (RLS). Key security properties:

- **SQL injection prevention**: `set_config()` is called via `$executeRaw` tagged template with bind parameters — no string interpolation
- **Transaction-scoped isolation**: `set_config(key, value, TRUE)` is equivalent to `SET LOCAL`, scoped to the batch transaction
- **Tenant ID validation**: HTTP uses UUID-like validation by default. RPC validation is an explicit `TenantContextInterceptorOptions.validateTenantId` opt-in throughout 0.x; both paths share the exported `TenantIdValidator` contract.
- **JWT extractor**: Does **not** verify JWT signatures — requires prior authentication middleware (documented in JSDoc)

## Current Guarantee Boundaries

- The standalone [doctor](./adoption/doctor.md) checks selected tables through
  the supplied application role. Verify the inventory against migrations.
  It reads the catalog and optionally probes rows without testing writes.
  Check the effective privileges of excluded shared tables separately.
- In 0.18.0, `readOnlySharedModels` limits the generated grant
  to `SELECT`. Review existing table, column, sequence, group and `PUBLIC`
  grants separately. Granting `SELECT` does not remove earlier privileges.
- Automatic fail-closed enforcement applies to Prisma model operations. Raw
  Prisma operations such as `$queryRaw` and `$executeRaw` bypass the extension
  and require `tenancyTransaction()` or an equivalent explicit transaction
  that performs parameterized `set_config()` and the raw operation through the
  same transaction client and connection.
- Inbound tenant restoration is covered for HTTP, Kafka, Bull, and gRPC.
  Kafka/Bull/gRPC format validation is opt-in throughout 0.x, and omitted RPC
  validation preserves the historical non-empty-string behavior. WebSocket
  tenant enforcement/restoration is not currently provided.
- Tenant extraction, propagation, format validation, and context restoration do
  not authenticate a caller or message producer, verify message signatures, or
  authorize the authenticated principal for the claimed tenant. Broker/channel
  authentication, message integrity, and principal-to-tenant authorization are
  application and deployment responsibilities. The interceptor copies only
  transport, operation, and an optional caller-supplied stable resource into
  invalid RPC diagnostics; the resource must not contain tenant/user IDs or
  secrets.
- The verified pooler contract is the repository's pinned PgBouncer transaction
  mode configuration. Prisma Data Proxy, managed poolers, and production-specific
  pooler settings remain outside the repository support guarantee. Deployment
  owners must validate the exact production configuration with equivalent
  isolation, rollback, reuse, and concurrency scenarios.
