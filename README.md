# Tsundoku

Tsundoku is a goal tracker, branded as the improvement of rnd (daily memos, reviews, remediation
tasks). You set a big goal ("get jacked and become a highly proficient TypeScript backend
engineer") and procrastinate on it. Tsundoku turns the goal into a curriculum and then into a
little of it every day, and makes skipping cost something without making the plan impossible.

## How it works

- **Goals to curriculum.** An AI drafts the curriculum for a goal; you can edit it by hand.
- **Daily activities.** The curriculum becomes daily activities, each with a unit, a floor (the
  least that counts) and a stretch.
- **OFFLINE days.** Days off are declared ahead of time (by H-1, the hour before the day starts),
  not after the fact.
- **Debt with interest, and bankruptcy.** Missed work becomes debt that grows. When it gets too
  large the plan goes bankrupt and is revised, with a cost.
- **Retrospective.** At the end of the range you look back and judge the goal honestly.
- **No early exit.** Once a goal starts, you finish it.

### AI

The AI is an optional helper on a free tier: Groq with a Qwen model first, an OpenRouter free
model as the fallback. It only drafts and revises curricula. Tsundoku works with the AI switched
off or out of quota: you write the curriculum yourself. Prompts will not be logged.

## Engine

A goal's state is not stored; it is **folded** from an append-only log of facts (`goal.created`,
`plan.approved`, `activity.logged`, OFFLINE marks, ratings, retrospective decisions). `foldGoal`
in `apps/api/src/engine` is a pure function: facts, today's date and the rules in, the goal's state
out (each day met, short, skipped, offline or missed; the debt and its multiplier; what is required
today; bankruptcy and the retrospective phase). It is specified by 30 scenario tables
(`apps/api/test/engine/scenarios`), each a list of facts and the state expected on given days, plus a
property test that resuming from a snapshot equals a full fold.

Folding runs in a `WorkerPool` of Bun workers. A task carries ids, not data: the worker reads the
facts and the latest snapshot over its own database connection (as the user, so row-level security
applies), folds, writes a snapshot per closed day, and returns a small summary. A late fact steps
back to an earlier snapshot. The pool cancels a slow fold at the database, replaces a crashed or
silent worker, and refuses work with a 503 when its queue is full.

Measured on a 16-thread laptop with 2,000 goals of 90 days (about 250 facts each), compose
Postgres:

| Workers | Warm burst of 2,000 (yesterday's snapshot exists) | Cold burst (no snapshots) | Event loop delay p99 |
|---|---|---|---|
| 1 | 616 requests/s | 32/s | 0.5 to 0.8 ms |
| 4 | 1,381/s | 99/s | 0.7 to 1.0 ms |
| 8 | 1,414/s | 105/s | 1.8 to 2.0 ms |
| 14 | 1,286/s | 114/s | 2.9 to 4.7 ms |

- Past 4 workers warm throughput did not grow measurably (cold still rose, 99 to 114/s); Postgres is
  the suspected limit, not cores.
- A warm fold costs about 1.4 ms end to end through a worker; the fold itself is about 2.6 microseconds
  a fact, so a fold of up to about 500 facts would be cheaper inline than through the pool;
  10,000 facts take about 28 ms, which would stall the event loop. The API always uses the pool,
  since counting the facts first costs about what inlining saves. Folds of one goal take an advisory
  lock, so concurrent requests for it run one after the other.
- A cold fold is write-bound (it writes a snapshot for each of the 90 closed days): about 43 ms a
  request at low load, against 1.4 ms warm. Snapshots make the difference.

## Goals, journal, sync

All routes take the bearer token of a signed-in user.

- `POST /goals` creates a goal in `drafting` (title, one to three areas, the range in active days,
  a start date not in the past); its days run in the timezone your settings had at that moment.
  At most three areas can be open across all your goals that are drafting, running or in
  retrospective, otherwise the answer is `goals.combination_locked`. `GET /goals` and
  `GET /goals/:id` read them back.
- `POST /goals/:id/plan` approves a hand-written curriculum as plan version 1 and starts the goal.
  A curriculum that does not cover the range or the goal's areas is refused with its issues listed.
- `POST /devices` registers a device by the id it made for itself (repeating it is harmless).
- `POST /facts` takes a device id and up to `FACTS_PUSH_MAX` (500) facts that device made:
  `activity.logged`, `day.marked_offline`, `day.unmarked_offline`, `debt.rated`,
  `settings.changed`. Facts the server alone writes (`goal.created`, `plan.approved`, the
  revision and retrospective ones) are never accepted. Each fact is answered separately:
  - `stored`: written, and it now has a `seq`;
  - `duplicate`: a fact with that id is already stored, nothing changes (pushing again after a
    lost answer is safe);
  - `rejected`, with a `reason` a client can switch on: `type_not_allowed`, `goal_not_found`,
    `goal_not_running`, `activity_not_in_plan`, `area_not_in_goal`, `offline_mark_too_late`,
    `unmark_too_late`, `id_taken`. A rejection reads the fact and the goal only, never the rest of
    the batch, so the order of a batch does not matter. A day can be marked offline only before
    the local midnight that starts it, in the goal's timezone (23:59:59 of the day before).

  The answer also carries `lastSeq`; a client that pushed knows to refresh its state.
- `GET /goals/:id/state` is the folded state as of today in the goal's timezone (days closed so
  far, debt, what is required today, offline allowance). `GET /today` lists every running goal
  with today's date, what each activity asks (floor plus the debt due, capped), and how much is
  logged.
- `GET /sync/pull?since=<seq>&limit=<n>` returns the user's facts after `since` in ascending `seq`
  (`since` defaults to `0`; `limit` is capped at `SYNC_PULL_PAGE_MAX`). The paging is keyset:
  the next request starts at the answer's `nextSince`, so a fact written meanwhile is never
  skipped or repeated. Only the last page (`hasMore: false`) carries every goal with its plan and
  the state of each running goal, so a client that has caught up needs no more requests.

Nothing is stored for a state: it is folded when asked. Folds are protected against a herd. The
state is cached in Valkey under a key made of the rules, the user, the goal, the goal's last `seq`
and the date, so a new fact is a new key, a restart with other `RULE_*` values reaches none of the
old entries, and an old answer is never served for new facts (entries expire after
`STATE_CACHE_TTL_S`, with jitter). Requests that miss on the same key share one fold, and
one that arrives just after it looks in the cache again. In a test, 200 concurrent state requests
over 10 goals cost at most 10 folds, and a second burst costs none; that test runs on the
in-memory cache, so it proves the coalescing and the key, not Valkey itself (the Valkey cache has
its own contract test). A cache that is down only
costs the folds.

## Status

Four backend slices exist. The skeleton: the HTTP shell (`/healthz`, `/readyz`), config and
graceful shutdown, Postgres and Valkey connections, and logs, metrics and traces into a local
Grafana stack. Accounts: email and password or Google sign-in, bearer sessions for the apps,
`/me` with your settings, sign out everywhere, account deletion, and row-level security on every
table that holds your data. The engine, and goals with a hand-written curriculum, the journal of
facts, progress state, Today and sync pull (above). The AI drafting, realtime updates and the rest
arrive in later slices; this README grows with them. The desktop and Android app sections will be added when those apps exist.

## Run the backend locally

You need [Bun](https://bun.sh) 1.4 and Docker.

```
docker compose -f deploy/compose.yaml up -d --wait
cp .env.example .env          # then set AUTH_SECRET: openssl rand -base64 32
bun install
bun run db:migrate
bun run dev
```

`db:migrate` applies the migrations as the database owner (`DATABASE_MIGRATION_URL`) and makes
sure the API's own login (`DATABASE_URL`, `tsundoku_api`) exists. The API never connects as the
owner: its role cannot bypass row-level security. It refuses to run if `DATABASE_URL` names a
superuser.

- API: http://127.0.0.1:4600 (`/healthz` answers when the process is up, `/readyz` when Postgres
  and Valkey answer too).
- Grafana: http://127.0.0.1:4630 (no login; opens on the API overview dashboard).
- Stop the stack with `docker compose -f deploy/compose.yaml down` (`-v` also drops its data).

Every port is bound to loopback only. Postgres is on 4632, Valkey on 4679, Prometheus on 4690,
Loki on 4610, Tempo on 4620 and the collector on 4617 (OTLP/gRPC) and 4618 (OTLP/HTTP).

### Accounts

Sign-up is closed by default (`SIGNUP_ENABLED=false`): Tsundoku is a one-person app for now. To
create your account, set `SIGNUP_ENABLED=true`, sign up, then set it back. Email verification is
on; until a mail provider arrives (`MAIL_TRANSPORT=log`, refused in production) the verification
link is written to the API's log.

```
curl -s localhost:4600/auth/sign-up/email -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"a long passphrase","name":"You"}'
# open the link from the log, then:
curl -si localhost:4600/auth/sign-in/email -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"a long passphrase"}' | grep -i set-auth-token
curl -s localhost:4600/me -H "authorization: Bearer <that token>"
```

The apps use bearer tokens, never cookies. Google sign-in is optional (`GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, with `<AUTH_BASE_URL>/auth/callback/google` as the redirect URI in the
Google console). The apps sign in through the system browser, following RFC 8252:

1. The app opens `/auth/native/google/start` with a PKCE challenge, its redirect URI (one of
   `NATIVE_REDIRECT_URIS`) and a state.
2. The browser goes to Google and comes back to the API.
3. The API sends the browser to the app's redirect URI with a one-time code. The code lives
   60 seconds and works once.
4. The app posts the code and its PKCE verifier to `/auth/native/exchange` and gets its token.

Sign-in and sign-up are limited to 5 a minute per client address, counted in Valkey.

### Telemetry protocol

`OTEL_EXPORTER_OTLP_PROTOCOL` picks how the API talks to the collector: `grpc` (the default, with
`OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4617`), `http/protobuf` or `http/json` (both with
`http://localhost:4618`). The endpoint is the bare address; the HTTP flavours add `/v1/<signal>`
themselves. A protocol aimed at the wrong port does not stop the API: exports fail and one warning
a minute says so. The default may change once the benchmark in B10 has compared the protocols.

If you copied `.env.example` before this change, copy it again (or set the two variables above):
the old endpoint, 4618, speaks HTTP only.

`bun run check` runs format check, lint, typecheck and tests. Integration tests use the compose
Postgres and Valkey and skip themselves when those are not running.

### Grafana note

Bun exposes no GC numbers, so the dashboard shows heap size and capacity, event loop delay, CPU
and RSS, not garbage collection pauses.

## Observability overhead

Measured in a later slice.
