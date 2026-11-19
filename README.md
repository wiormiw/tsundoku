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

## Status

Slice 1, the backend skeleton, is all that exists: the HTTP shell (`/healthz`, `/readyz`),
config and graceful shutdown, Postgres and Valkey connections, and logs, metrics and traces into
a local Grafana stack. The features above arrive in later slices; this README grows with them. The
desktop and Android app sections will be added when those apps exist.

## Run the backend locally

You need [Bun](https://bun.sh) 1.4 and Docker.

```
docker compose -f deploy/compose.yaml up -d --wait
cp .env.example .env
bun install
bun run dev
```

- API: http://127.0.0.1:4600 (`/healthz` answers when the process is up, `/readyz` when Postgres
  and Valkey answer too).
- Grafana: http://127.0.0.1:4630 (no login; opens on the API overview dashboard).
- Stop the stack with `docker compose -f deploy/compose.yaml down` (`-v` also drops its data).

Every port is bound to loopback only. Postgres is on 4632, Valkey on 4679, Prometheus on 4690,
Loki on 4610, Tempo on 4620 and the OTLP/HTTP collector on 4618.

`bun run check` runs format check, lint, typecheck and tests. Integration tests use the compose
Postgres and Valkey and skip themselves when those are not running.

### Grafana note

Bun exposes no GC numbers, so the dashboard shows heap size and capacity, event loop delay, CPU
and RSS, not garbage collection pauses.

## Observability overhead

Measured in a later slice.
