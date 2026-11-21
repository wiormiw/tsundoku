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
in `packages/engines` is a pure function: facts, today's date and the rules in, the goal's state
out (each day met, short, skipped, offline or missed; the debt and its multiplier; what is required
today; bankruptcy and the retrospective phase). It is specified by 30 scenario tables
(`packages/engines/scenarios`), each a list of facts and the state expected on given days, plus a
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

## Status

Two backend slices exist. The skeleton: the HTTP shell (`/healthz`, `/readyz`), config and
graceful shutdown, Postgres and Valkey connections, and logs, metrics and traces into a local
Grafana stack. Accounts: email and password or Google sign-in, bearer sessions for the apps,
`/me` with your settings, sign out everywhere, account deletion, and row-level security on every
table that holds your data. Goals, the daily plan and the rest arrive in later slices; this README
grows with them. The desktop and Android app sections will be added when those apps exist.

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
