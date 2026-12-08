# Reproduce the RLS extension benchmark

The benchmark measures the client latency of two tenant reads developers commonly implement with Prisma. For each read, the baseline is a manual PostgreSQL row-level security (RLS) transaction. The extension performs the same transaction-local `set_config()` and query for the same application role and tenant.

| Read | Manual transaction | Tenancy extension | Rows per call |
| --- | --- | --- | ---: |
| Tenant list, `user.findMany()` | C | D | 402 |
| Primary-key lookup, `user.findUnique()` | E | F | 1 |

The timer covers one awaited Prisma call or manual transaction, including database round trips and result materialization. Both paths read the active tenant context and share a Prisma client connection pool. Entering the context happens outside the timer. A and B are admin reference reads that bypass RLS. A reads all 1,005 users and B applies a tenant filter that returns 402. Use D minus C and F minus E to estimate the change in read latency when adopting the extension in place of hand-written RLS transactions.

## Reproduce the four runs

Use a **dedicated disposable database**. Each process runs [the fixture SQL](https://github.com/nestarc/nestjs-tenancy/blob/main/test/e2e/setup.sql), which drops and recreates `users`, `force_owner_users`, and `countries` with `CASCADE`, creates `app_user` if needed and grants it fixture permissions. The runner then adds 1,000 users to the five seed users. Both connection URLs must specify the same TCP host, port and database, with distinct login roles. The only supported URL query parameter is `sslmode`. The admin needs privileges to prepare the fixtures and bypass RLS. The application role must be a non-superuser without `BYPASSRLS`.

Run `npm ci` from the repository root. This shell example starts its own container on a dynamically assigned loopback port and saves each result to a new directory. To specify an available port, replace `127.0.0.1::5432` with, for example, `127.0.0.1:55433:5432`.

```sh
(
  set -eu
  bench_container=$(docker run --detach --rm --publish 127.0.0.1::5432 \
    --env POSTGRES_USER=tenancy --env POSTGRES_PASSWORD=tenancy \
    --env POSTGRES_DB=tenancy_benchmark \
    postgres:16.15-alpine@sha256:cf78e76683b9ca8c5733cbbdce6c9262b45b6767934dd0a95e671f9a0fc20685)
  trap 'docker stop "$bench_container" >/dev/null' EXIT
  until docker exec "$bench_container" pg_isready -h 127.0.0.1 -U tenancy -d tenancy_benchmark >/dev/null; do
    sleep 1
  done
  bench_address=$(docker port "$bench_container" 5432/tcp)
  export DATABASE_URL="postgresql://tenancy:tenancy@${bench_address}/tenancy_benchmark"
  export APP_DATABASE_URL="postgresql://app_user:app_user@${bench_address}/tenancy_benchmark"
  bench_results=$(mktemp -d)
  echo "Saving results to $bench_results"
  for run in 1 2 3 4; do
    npm run bench -- --allow-fixture-reset --warmup 50 --iterations 500 \
      --output "$bench_results/run-$run.json"
  done
)
```

Each `npm run bench` starts a fresh Node process and generates Prisma Client from the test schema. The runner requires explicit reset consent and writes only to a new output file. `BENCH_ALLOW_FIXTURE_RESET=1` and `BENCH_OUTPUT` are the environment equivalents of the two flags. For a smoke test, use `--warmup 2 --iterations 5`.

## Read the 0.16.6 results

Each process runs A and B first, followed by the list pair C/D and the lookup pair E/F. It warms both paths of a pair before recording 500 samples per path. It issues one call at a time and alternates the order for consecutive pairs (manual then extension, extension then manual). Before timing, the runner checks that both paths return the expected tenant's list of primary keys and the same row for the lookup. It also checks the row count on every warmup and measured call.

The [root README](../README.md#performance) summarizes four consecutive runs against one PostgreSQL container. For each path, pool its 2,000 measured durations across runs to calculate the mean and nearest-rank p95 (the 1,900th shortest duration). To see how much the difference varied, calculate the extension mean minus the corresponding manual mean **within each run**, then report the smallest and largest of those four differences. A positive difference means the extension took longer. These warm, sequential measurements cover the two read shapes and fixture sizes above. Concurrency, pool contention, writes and full HTTP request latency require separate measurements.

Schema v2 JSON stores unrounded timings and row counts for every measured call, scenario summaries, comparisons, warmup and iteration counts, runtime and database versions, UTC timestamps, and source provenance. `source.before` and `source.after` include the Git revision, worktree dirty state and SHA-256 hashes of the benchmark, runtime and fixture sources. Check `source.sourcesChangedDuringRun` before using a run. Repeat the measurement if the commit or scoped hashes changed. Keep the matching source revision and any uncommitted changes alongside the results.

The four raw 0.16.6 artifacts are [run 1](./results/0.16.6/run-1.json), [run 2](./results/0.16.6/run-2.json), [run 3](./results/0.16.6/run-3.json), [run 4](./results/0.16.6/run-4.json).

## Historical verification run (schema v1)

The [2026-09-10 artifact](./results/2026-09-10-documentation-remediation.json) records one fixed-order run of five scenarios on an Apple M1 Pro with Node 24.11.1, Prisma 7.10.0 and isolated PostgreSQL 16.15. The container image was `postgres:16.15-alpine@sha256:cf78e76683b9ca8c5733cbbdce6c9262b45b6767934dd0a95e671f9a0fc20685`. The remediation worktree was dirty, with stable scoped hashes during the run.

After 50 warmup calls per scenario, the extension list read averaged 3.837 ms and the manual RLS list read averaged 3.529 ms, a difference of +0.308 ms. The file contains all 2,500 measured samples. In v1, E was an unpaired `findFirst` reference. Use the v2 runs above for the 0.16.6 primary-key comparison.

## Check reporting without a database

```sh
node --require ts-node/register --test benchmarks/report.test.cjs
npm run bench -- --help
```
