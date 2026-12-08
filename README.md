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
- **Trials.** A milestone can end with a trial that proves it was learned, not only attended: you
  explain the idea as if teaching a junior and show it (your code, your own figures, or a worked
  answer), optionally against a clock that does not pause. A grader asks two or three follow-up
  questions about the weakest parts, then scores the fixed four criteria (correct, complete, limits,
  follow-ups) and the milestone's own, each met, partly or not met, quoting your words for every
  score. It passes at 70 with nothing unmet; "Not yet" lists what to practise, and you can retry at
  any time. Passed explanations stay as lessons. With the AI off you score yourself, marked
  self-scored.
- **Help when stuck.** On a hard activity, "I'm stuck" climbs a ladder one rung at a time: a nudge,
  the approach, the full explanation. Hints are kept for a day and never count toward a trial.

### AI

The AI is an optional helper on a free tier: Groq with a Qwen model first, an OpenRouter free
model as the fallback. It drafts and revises plans, from your own words or from a YouTube or Instagram
video, and nothing starts until you approve it; it also grades trials (temperature 0, a quote for
every score) and writes hints. Your figures go to it only inside a trial you hand in. Tsundoku works with the AI switched off or
out of quota: you write the plan yourself. Prompts are never logged.

## Engine

A goal's state is not stored; it is **folded** from an append-only log of facts (`goal.created`,
`plan.approved`, `activity.logged`, OFFLINE marks, ratings, retrospective decisions). The fold is a
pure function in C# (`engine/`): facts, today's date and the rules in, the goal's state out (each day
met, short, skipped, offline or missed; the debt and its multiplier; what is required today;
bankruptcy and the retrospective). Native AOT compiles it to a shared library that the API, on Bun,
calls in-process through `bun:ffi`. It is specified by 35 scenario tables
(`apps/api/test/engine/scenarios`), run against the C# code and again through the built library.

Folds run in a pool of Bun workers, since a native call blocks its thread. A task carries ids, not
data: the worker reads the facts and the latest snapshot over its own database connection (as the
user, so row-level security applies), folds, writes snapshots, and returns a small summary. The pool
cancels a slow fold at the database, replaces a crashed or silent worker, and refuses work with a 503
when its queue is full. On a 16-thread laptop the fold call takes 0.7 ms from yesterday's snapshot
and 5 ms for a whole year from nothing; an empty native call takes 4 µs.

## Goals, journal, sync

All routes take the bearer token of a signed-in user.

- `POST /goals` creates a goal in `drafting` (title, one to three areas, the range in active days,
  a start date not in the past); its days run in the timezone your settings had at that moment.
  At most three areas can be open across all your goals that are drafting, running or in
  retrospective, otherwise the answer is `goals.combination_locked`. `GET /goals` and
  `GET /goals/:id` read them back.
- `POST /goals/:id/rename` gives a goal a new `title`, in any status (a `goal.renamed` fact).
- `POST /goals/:id/plan` approves a hand-written curriculum as plan version 1 and starts the goal.
  A curriculum that does not cover the range or the goal's areas is refused with its issues listed.
- `POST /goals/:id/revision` changes a running goal's plan from tomorrow on: at most 30 % of what
  remains (`PLAN_REVISION_MAX_RATIO`), never what is past, and an activity keeps its unit.
- `GET /goals/:id/retrospective` says how the goal went. Once its active days are used up,
  `POST /goals/:id/prolong` adds days and `POST /goals/:id/end` closes it. There is no other way out.
- `POST /goals/:id/draft` asks the AI for a plan (`instructions`, or a `videoUrl` to make it from);
  `GET /goals/:id/draft` has the proposal, to edit and approve like one written by hand.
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

## In the background

- **Live updates.** `POST /realtime/ticket`, then a WebSocket on `/ws?ticket=...`: new facts, a
  recomputed state and a finished draft reach every device. A device that missed something says what
  it has (`hello`) and pulls the rest.
- **Durable jobs.** A job is a row written in the transaction that causes it, sent to BullMQ and
  deleted when it has finished, so neither a crash nor a lost queue loses one. They recompute a goal
  after new facts and at its local midnight, write AI drafts, and send the reminder mails.
- **Under load** the API refuses the least important requests first, quickly and with a `Retry-After`.
  With `deploy/load/reconnect-burst.js` on a 16-thread laptop, 200 devices reconnecting at once were
  served at 430 requests a second (p95 100 ms); at 2,000 devices the answers it gave stayed at a p95
  of 237 ms, with no errors or timeouts, and the rest were asked to come back.

## Status

The backend is complete: accounts, goals and plans, the journal, sync, live updates, background jobs,
AI drafts, retrospectives, reminders, and a setup for one server. The desktop app is complete: sign-in,
the local store, sync and live updates, and its screens (Today, goals with plan, calendar and stats,
the goal wizard, revisions, the retrospective, trials and help when stuck, settings), plus the tray, quick log and reminders. The
Android app is next.

## Run the backend locally

You need [Bun](https://bun.sh) 1.4, Docker, and the .NET 11 SDK with clang for the engine
(`bun run engine:build` looks for the SDK in `~/dotnet` first). Plans from videos need `yt-dlp`.

```
docker compose -f deploy/compose.yaml up -d --wait
cp .env.example .env          # then set AUTH_SECRET: openssl rand -base64 32
bun install
bun run engine:build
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
on; with `MAIL_TRANSPORT=log` (refused in production) the verification link is written to the API's
log, and with `resend` it is mailed.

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
a minute says so.

`bun run check` runs format check, lint, typecheck, the engine build and the tests. Integration tests use the compose
Postgres and Valkey and skip themselves when those are not running.

### Grafana note

Bun exposes no GC numbers, so the dashboard shows heap size and capacity, event loop delay, CPU
and RSS, not garbage collection pauses.

## Speech to text on your own machine

A plan made from a video without captions needs its audio turned into text. By default that goes to the
primary AI provider (Groq's Whisper). `services/transcriber` does it locally instead: a small Python
(FastAPI) service running [faster-whisper](https://github.com/SYSTRAN/faster-whisper), answering the
same OpenAI-compatible `POST /v1/audio/transcriptions`, so the API only needs its address. No quota, and
the audio never leaves the machine.

- With the dev stack: `docker compose -f deploy/compose.yaml up -d --wait transcriber`, then
  `SPEECH_BASE_URL=http://127.0.0.1:4699/v1` in `.env`. The model (`small` by default,
  `TRANSCRIBER_MODEL`) downloads into a volume on first start.
- The server compose file runs it and points the API at it.
- `bun run transcriber:test` runs its lint, type check and tests (it needs [uv](https://docs.astral.sh/uv/)).

The model runs in worker processes, not threads, so work nobody waits for any more can be stopped: a
transcription past `TRANSCRIBER_TIMEOUT_S` (504), or whose client hung up, has its process killed and
replaced. `TRANSCRIBER_CONCURRENCY` is how many run at once (each process holds its own copy of the
model). On SIGTERM `/readyz` answers 503 at once, requests in flight get `TRANSCRIBER_GRACEFUL_SHUTDOWN_S`
to finish, and then the processes are stopped. Logs are JSON lines in the API's shape, with the request
id. `TRANSCRIBER_API_KEY` makes it ask for a bearer key (the API's `SPEECH_API_KEY`).

On a 16-thread laptop CPU the `small` model transcribed a 19-second clip in about 7 seconds, cold.

## Desktop app

`apps/desktop` is a Tauri 2 app with a Svelte 5 webview. Rust holds all state and does all I/O: a
SQLite store (sqlx), the sync engine, the live link, and the session token, which is kept only in the
system keychain. The webview calls typed commands (`src/lib/bindings.ts`, generated by `cargo test`)
and listens for events. Changes are written locally first and pushed when the server answers, so the
app works offline.

What it shows: Today (each running goal's floors with one-tap logging, the pace forecast against the
deadline, debt, and offline days), a page per goal (plan, calendar where coming days can be marked
offline, stats), a wizard that drafts a plan with AI or by hand, revisions shown as a diff with the
change budget, the retrospective (prolong or end), and settings (dark, light or system theme; a firm,
strict or calm coach voice for every nudge; reminder times). Closing the window keeps the app in the
tray, whose menu logs what is left of a floor in one click. The quick-log window opens from the tray,
a global shortcut, or `tsundoku --quick-log`; on Wayland, where global shortcuts do not work, bind that
command in the desktop's own shortcut settings. Morning and evening reminders are local notifications,
in each goal's timezone. On Linux the tray needs `libayatana-appindicator`; without it the app runs
without a tray and closing the window quits.

You need Rust 1.94, the [Tauri prerequisites](https://tauri.app/start/prerequisites/) (on Linux
`webkit2gtk-4.1`), and preferably a Secret Service keyring (GNOME Keyring, KWallet or KeePassXC) for the
token. Without one the token is kept in an owner-only file (`token.json`) in the app's data folder.

```
bun run dev              # the API, in another terminal
bun run desktop:dev      # builds and opens the app against http://127.0.0.1:4600
bun run desktop:check    # cargo fmt, clippy, tests, and the webview's tests
bun run desktop:release  # AppImage, deb and rpm in target/release/bundle (Linux)
```

Packaging on Linux needs `libayatana-appindicator` installed on the build machine (the bundler
refuses without it).

To look at the screens without Rust, run `bun run dev` in `apps/desktop` and open
`http://localhost:4611/?mock#/today` (add `&theme=light`, or `?mock=signedout`): a dev-only stand-in
answers the commands from `src/dev/fixtures.ts`.

The server address can be changed on the sign-in screen (it applies at the next start). Google
sign-in opens the system browser and comes back through the `tsundoku://` link, which a dev build
registers for itself. After changing a migration or a query, run `bun run desktop:sqlx` to refresh
the committed offline query data (`.sqlx/`); builds never need a database.

The sync rules are pinned by the same scenario files the API is tested with
(`packages/contracts/sync-scenarios`). `cargo test --test api` runs the client against a live API
when `TSUNDOKU_TEST_EMAIL` and `TSUNDOKU_TEST_PASSWORD` name a verified account, and skips otherwise.

## Observability overhead

`GET /today` with 32 clients for 15 seconds, the API in its container exporting OTLP over gRPC; the
mean of two runs on a 16-thread laptop.

| `OBSERVABILITY_LEVEL` | Requests a second | p95 |
|---|---|---|
| `off` | 1,002 | 51 ms |
| `metrics` | 870 | 60 ms |
| `traces-sampled` (10 %, the default) | 766 | 69 ms |
| `traces-full` | 689 | 77 ms |

## Running it on a server

`deploy/compose.prod.yaml` runs Caddy (TLS), the API, Postgres and Valkey on one machine with Docker.
Put these in `.env.prod` at the root of the checkout; any other setting of `.env.example` can follow.

```
SITE=tsundoku.example.com          # its DNS points here; Caddy gets the certificate
AUTH_BASE_URL=https://tsundoku.example.com
POSTGRES_PASSWORD=...              # openssl rand -hex 24, one each
API_DB_PASSWORD=...
AUTH_SECRET=...
MAIL_TRANSPORT=resend
RESEND_API_KEY=...
LLM_PRIMARY_API_KEY=...            # optional
OBSERVABILITY_LEVEL=off            # or an OTEL_EXPORTER_OTLP_ENDPOINT to send to
```

```
docker compose -f deploy/compose.prod.yaml --env-file .env.prod up -d --build --wait
```

Run the same command to update: migrations run first, and the old API finishes its requests.

| To | Do (each starts with `docker compose -f deploy/compose.prod.yaml --env-file .env.prod`) |
|---|---|
| back up | `exec -T postgres pg_dump -U postgres -Fc tsundoku > tsundoku.dump` |
| restore | `exec -T postgres pg_restore -U postgres -d tsundoku --clean --if-exists < tsundoku.dump` |
| read the API's log | `logs -f api` |
| see jobs it gave up on | `exec postgres psql -U postgres tsundoku -c "select key, type, error from outbox where dead_at is not null"` |
| run them again | `exec postgres psql -U postgres tsundoku -c "update outbox set dead_at = null, dispatches = 0, available_at = now() where dead_at is not null"` |

Only Postgres holds anything that matters; Valkey can be restarted or emptied at any time.
