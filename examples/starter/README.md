# Tenant isolation with NestJS 12, Prisma 7 and PostgreSQL

This standalone project installs `@nestarc/tenancy@0.17.0` from npm. You can move it outside the source repository. It uses the same [projects endpoint](https://github.com/nestarc/nestjs-tenancy/blob/main/examples/quickstart/app.ts) as the NestJS 11 demo.

## Run it

Use Node.js `^22.23.4` or `^24.22.1`, npm and a running Docker daemon with Compose v2 or later. With nvm, run `nvm install` and `nvm use` in this folder first.

```sh
npm ci
npm start
```

Startup generates the Prisma client, compiles the app, provisions a fresh PostgreSQL 16 container and checks three requests against the local API. Expect these results before the server announces it is ready.

| Caller | Selected tenant | HTTP | Result |
| --- | --- | --- | --- |
| Alice | A | 200 | Alice project |
| Bob | B | 200 | Bob project |
| Alice | B | 403 | Forbidden |

Try the same query yourself in another terminal (Bash or Zsh).

```sh
a=11111111-1111-4111-8111-111111111111
b=22222222-2222-4222-8222-222222222222
projects() {
  curl -sS -w '\nHTTP %{http_code}\n' http://127.0.0.1:3000/projects \
    -H "Authorization: Bearer demo-$1" -H "X-Tenant-Id: $2"
}
projects alice "$a"
projects bob "$b"
projects alice "$b"
```

Create a project for Alice, then list the projects for both tenants again.

```sh
curl -sS http://127.0.0.1:3000/projects \
  -H 'Authorization: Bearer demo-alice' -H "X-Tenant-Id: $a" \
  -H 'Content-Type: application/json' -d '{"name":"Design review"}'
projects alice "$a"
projects bob "$b"
```

Stop with Ctrl+C. Each run owns a separate, disposable Compose project with a random database port on loopback. Stopping the app removes its database, including your changes. If interrupted by a hard kill, run `docker compose -f compose.yaml -p <project> down --volumes` from this folder using the exact project name logged at startup.

## Run the checks once

```sh
npm test
```

The tests use a free HTTP port. They check simultaneous reads, reject an invalid token and a cross-tenant write, and confirm that a client-supplied tenant ID cannot change the owner of a new project. A separate SQL check verifies row visibility and write restrictions with the application role. The test exits after cleanup.

The `verifyTransactions()` example in `verify.ts` also runs both explicit
transaction helpers concurrently, rolls back a write and checks the result
through the other helper. The same code works before and after the 0.17.0
migration. Keep the unextended Prisma client private and use the supplied
`tx` for all work inside a transaction.

The worker example shares the app's Prisma pool with HTTP requests. It looks
up the original task and current membership on every attempt. The example
revokes a grant between a failed attempt and a retry, then checks both tenants
for unexpected writes. Replace its in-memory task and grant maps with your
own trusted records.

## Adapt it

- Replace the public demo credentials in `auth.ts` with your authentication provider and trusted membership lookup. A tenant header only selects a tenant. The app verifies membership before querying.
- In `app.ts`, keep the base client private and query through the extended client. PostgreSQL uses the transaction-local tenant context and the policies in `setup.sql` to filter rows.
- Treat `run.mjs`, `database.ts`, the public passwords, `db push` and seed data as local demo tooling. For deployment use reviewed migrations, separate database roles, application secrets and your own server bootstrap. Never point the demo at a shared database.
- See [integration instructions](https://nestarc.dev/packages/tenancy/installation), [session cookies](https://nestarc.dev/packages/tenancy/extractors#session-cookie-and-tenant-selection) and [transaction guidance](https://nestarc.dev/packages/tenancy/agent-guide).
