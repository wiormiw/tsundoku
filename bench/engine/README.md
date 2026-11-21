# Engine benchmark

Measures `foldGoal` and the `WorkerPool` on realistic goals: a 3-area plan and 90 days of
activity (about three logs a day, a tenth of them short, one day in twenty skipped, an OFFLINE
mark every 30 days), written through `appendFacts` under `asUser`.

Run it against a throwaway database, never the one you develop in:

```
docker exec tsundoku-postgres-1 psql -U postgres -c 'create database tsundoku_bench'
export DATABASE_MIGRATION_URL=postgres://postgres:tsundoku@127.0.0.1:4632/tsundoku_bench
export DATABASE_URL=postgres://tsundoku_api:tsundoku_api@127.0.0.1:4632/tsundoku_bench
bun --env-file=.env apps/api/scripts/migrate.ts     # from the repository root
cd bench/engine
bun seed.ts 2000     # goals (and their users), 90 days each
bun inline.ts        # foldGoal alone, by fact count
bun burst.ts 2000    # pool burst, cold then warm, for 1, 4, 8 and cores-2 workers; then low load
docker exec tsundoku-postgres-1 psql -U postgres -c 'drop database tsundoku_bench'
```

`burst.ts` empties `goal_snapshot` before each pool size, runs the burst cold, then again warm.

## Latest numbers (16 threads, Bun 1.4.4, Postgres 18, 2,000 goals, 489,951 facts)

Inline `foldGoal` (facts in hand):

| Facts | Days | Median | p99 |
|---|---|---|---|
| 53 | 18 | 140-160 us | 0.6-1.0 ms |
| 190 | 71 | 470-500 us | 1.1-1.6 ms |
| 964 | 357 | 2.5-3.2 ms | 5-6.5 ms |
| 9,628 | 3,571 | 27-29 ms | 41-49 ms |

Pool burst of 2,000 distinct goals (latency includes waiting in the queue):

| Workers | Run | Wall ms | req/s | p50 ms | p99 ms | loop p99 ms | loop max ms | pg conns | failed |
|---|---|---|---|---|---|---|---|---|---|
| 1 | cold | 62475 | 32 | 31089 | 61864 | 0.82 | 21.8 | 2 | 0 |
| 1 | warm | 3247 | 616 | 1788 | 3206 | 0.53 | 4.0 | 2 | 0 |
| 4 | cold | 20251 | 99 | 10051 | 20039 | 1.00 | 2.1 | 8 | 0 |
| 4 | warm | 1448 | 1381 | 802 | 1413 | 0.71 | 1.2 | 8 | 0 |
| 8 | cold | 18959 | 105 | 9253 | 18721 | 1.84 | 8.2 | 16 | 0 |
| 8 | warm | 1415 | 1414 | 836 | 1372 | 1.97 | 5.0 | 16 | 0 |
| 14 | cold | 17485 | 114 | 8468 | 17308 | 4.70 | 16.6 | 28 | 0 |
| 14 | warm | 1556 | 1286 | 827 | 1503 | 2.89 | 6.3 | 28 | 0 |

Round trip at low load (one worker, one request at a time): cold p50 43.5 ms (p99 68 ms), warm
p50 1.44 ms (p99 4.0 ms). Postgres connections are two per worker (its pool and its control pool).

`FOLD_INLINE_MAX_FACTS` = 500: about 2.6 us a fact inline puts the 1.44 ms warm round trip at
roughly 550 facts.
