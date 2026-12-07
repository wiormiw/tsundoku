import * as v from 'valibot';
import {
	assertNestedBudget,
	baseEnv,
	bool,
	int,
	list,
	oneOfEnv,
	str,
	url,
} from '@tsundoku/lib/config';
import { ENGINE_LIBRARY } from '#src/infra/engine.ts';
import type { LlmProvider, RuleOverrides } from '#src/infra/types.ts';
import { MAIL_TRANSPORTS } from '#src/infra/mailer.ts';
import {
	DEFAULT_OBSERVABILITY_LEVEL,
	DEFAULT_TRACE_SAMPLE_RATIO,
	OBSERVABILITY_LEVELS,
	OTLP_PROTOCOLS,
} from '@tsundoku/lib/observability';

// A share between 0 and `max` (1 unless given), which `int` can't express.
const ratio = (fallback: number, max = 1) =>
	v.pipe(
		v.optional(v.string(), String(fallback)),
		v.transform(Number),
		v.number('must be a number'),
		v.minValue(0, 'must be at least 0'),
		v.maxValue(max, `must be at most ${max}`),
	);

// Text whose default also stands in for an empty value, as `KEY=` gives in a copied .env.example.
const filled = (fallback: string) =>
	v.pipe(
		v.optional(v.string(), fallback),
		v.transform((value) => value || fallback),
	);

// A time of day, HH:MM.
const clockTime = (fallback: string) =>
	v.pipe(v.optional(v.string(), fallback), v.regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM'));

// One of the engine's rule numbers, unset unless the deployment overrides it: the defaults live in
// the .NET engine (Rules.cs), which also checks a value's type (an integer rule refuses 2.5) and
// that the rules cohere, when the API starts.
const rule = () =>
	v.optional(
		v.pipe(
			v.string(),
			v.transform(Number),
			v.number('must be a number'),
			v.minValue(0, 'must be at least 0'),
		),
	);

// Every core but two, at most 4: warm throughput did not grow measurably past 4 workers on a
// 16-thread machine (1,381/s at 4, 1,414/s at 8), and each worker costs database connections, so a
// big machine would overrun DB_MAX_CONNECTIONS (assertEnvBudgets).
const defaultWorkerPoolSize = Math.min(Math.max(1, (navigator.hardwareConcurrency || 1) - 2), 4);

/** Deployment settings: what legitimately differs between a laptop and production. */
export const Env = v.object({
	...baseEnv,
	// The repo's own ports and deadlines.
	// grpc on 4617 by default; the HTTP flavours are on 4618 (the benchmark in B10 picks the default).
	OTEL_EXPORTER_OTLP_PROTOCOL: oneOfEnv(OTLP_PROTOCOLS, 'grpc'),
	OTEL_EXPORTER_OTLP_ENDPOINT: url('http://localhost:4617'),
	SHUTDOWN_TIMEOUT_MS: int({ min: 0, default: 30_000 }),
	// Retry-After on a request cut off by shutdown: by then another instance takes it.
	SHUTDOWN_RETRY_AFTER_S: int({ min: 1, default: 5 }),
	PRE_STOP_DELAY_MS: int({ min: 0, default: 3000 }),

	PORT: int({ min: 1, max: 65_535, default: 4600 }),
	// `api` runs no jobs; the others do. Every role serves HTTP (the probes need it).
	ROLE: oneOfEnv(['api', 'worker', 'all'], 'all'),
	// A proxy of ours is in front and nothing else can reach the port: client addresses come from it.
	TRUST_PROXY: bool(false),
	REQUEST_TIMEOUT_MS: int({ min: 100, default: 10_000 }),
	// Bun refuses a larger body before it is read; the body-limit middleware answers it as a 413.
	MAX_REQUEST_BODY_BYTES: int({ min: 1024, default: 1_048_576 }),
	// How long one readiness probe of Postgres or Valkey may wait: a slower answer is a failure.
	HEALTH_CHECK_TIMEOUT_MS: int({ min: 100, default: 1000 }),
	// Added to the connect timeouts to bound startup as a whole, so each can run out and report.
	STARTUP_SLACK_MS: int({ min: 0, default: 2000 }),

	DATABASE_URL: url(),
	// The owner connection, read only by `db:migrate`; the API never opens it.
	DATABASE_MIGRATION_URL: v.optional(url()),
	// How long `db:migrate` may run as a whole.
	MIGRATION_TIMEOUT_MS: int({ min: 1000, default: 60_000 }),
	DB_POOL_MAX: int({ min: 1, max: 200, default: 10 }),
	DB_IDLE_TIMEOUT_S: int({ min: 1, default: 30 }),
	DB_CONNECT_TIMEOUT_S: int({ min: 1, default: 5 }),
	DB_CLOSE_TIMEOUT_S: int({ min: 1, default: 5 }),
	// Connections are recycled after this, before infrastructure drops them silently.
	DB_MAX_LIFETIME_S: int({ min: 60, default: 1800 }),
	// Enforced by Postgres itself, so a slow query or a lock wait gives its connection back instead
	// of holding one of DB_POOL_MAX until it finishes. Under REQUEST_TIMEOUT_MS on purpose.
	DB_STATEMENT_TIMEOUT_MS: int({ min: 0, default: 5000 }),
	DB_LOCK_TIMEOUT_MS: int({ min: 0, default: 2000 }),
	DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: int({ min: 0, default: 10_000 }),
	DB_SLOW_QUERY_MS: int({ min: 0, default: 200 }),

	// What the server may open in all: the API's pool and every worker's must fit under it.
	DB_MAX_CONNECTIONS: int({ min: 1, default: 90 }),

	// The fold workers. Each owns a small database pool, so size x pool is a budget (assertEnvBudgets).
	WORKER_POOL_SIZE: int({ min: 1, max: 256, default: defaultWorkerPoolSize }),
	WORKER_DB_POOL_MAX: int({ min: 1, max: 20, default: 2 }),
	// Folds waiting for a worker; past it a request is refused with a 503.
	WORKER_QUEUE_MAX: int({ min: 0, default: 1000 }),
	// A fold running longer is cancelled; a worker silent WORKER_KILL_GRACE_MS after that is killed.
	FOLD_TIMEOUT_MS: int({ min: 100, default: 5000 }),
	WORKER_KILL_GRACE_MS: int({ min: 10, default: 2000 }),
	WORKER_START_TIMEOUT_MS: int({ min: 100, default: 5000 }),
	// A worker that cannot start is retried this often, so a database outage does not spin.
	WORKER_RESPAWN_DELAY_MS: int({ min: 10, default: 1000 }),
	// Bounds the pid-cancel sent through the control pool before a worker is killed or stopped.
	WORKER_CANCEL_TIMEOUT_MS: int({ min: 10, default: 1000 }),
	// A late fact makes a snapshot stale; the fold steps back this many snapshots, then from scratch.
	FOLD_SNAPSHOT_STEPS: int({ min: 1, default: 8 }),

	// Facts one POST /facts may carry; more is a 400 and the client sends them in batches.
	FACTS_PUSH_MAX: int({ min: 1, default: 500 }),
	// Facts one GET /sync/pull page carries at most, and the size of a page when none is asked.
	SYNC_PULL_PAGE_MAX: int({ min: 1, default: 500 }),

	// Load shedding: how many requests run at once adapts between these, down when one takes longer
	// than the target; past the loop delay or memory share only critical requests are taken.
	SHED_MIN_IN_FLIGHT: int({ min: 1, default: 20 }),
	SHED_MAX_IN_FLIGHT: int({ min: 1, default: 500 }),
	SHED_TARGET_LATENCY_MS: int({ min: 1, default: 1000 }),
	SHED_MAX_LOOP_DELAY_MS: int({ min: 1, default: 200 }),
	SHED_MAX_MEMORY_RATIO: ratio(0.9),

	// The share of a running goal's remaining activities one revision may change.
	PLAN_REVISION_MAX_RATIO: ratio(0.3),

	// Durable jobs. One runs this long at most, and is tried this often, waiting longer each time.
	JOB_CONCURRENCY: int({ min: 1, default: 4 }),
	JOB_TIMEOUT_MS: int({ min: 100, default: 30_000 }),
	JOB_ATTEMPTS: int({ min: 1, default: 5 }),
	JOB_BACKOFF_MS: int({ min: 10, default: 1000 }),
	// How often the outbox is read when it was last found empty, and how many rows at a time.
	OUTBOX_POLL_MS: int({ min: 10, default: 500 }),
	OUTBOX_BATCH: int({ min: 1, default: 100 }),
	// A job that has not finished after the lease is sent again (Valkey may have lost it)...
	OUTBOX_LEASE_S: int({ min: 1, default: 300 }),
	// ...this often, then it is given up on: it may be what kills its worker.
	OUTBOX_MAX_DISPATCHES: int({ min: 1, default: 5 }),
	// Days end at the same midnight for everyone: their folds are spread over this long.
	DAY_CLOSE_SPREAD_S: int({ min: 0, default: 120 }),

	// Sockets. A ticket waits this long for its upgrade, and is good for one.
	REALTIME_TICKET_TTL_S: int({ min: 5, max: 300, default: 30 }),
	// A user's next socket past this closes their oldest.
	WS_MAX_PER_USER: int({ min: 1, default: 5 }),
	// Bun pings a quiet socket before this and closes one that stays silent past it.
	WS_IDLE_TIMEOUT_S: int({ min: 8, max: 960, default: 120 }),
	// A larger frame closes the socket (Bun enforces it).
	WS_MAX_MESSAGE_BYTES: int({ min: 1024, default: 65_536 }),
	// A slow consumer whose unsent output passes this is closed, instead of buffering without end.
	WS_BACKPRESSURE_LIMIT_BYTES: int({ min: 65_536, default: 1_048_576 }),

	// The .NET engine's shared library; by default where `bun run engine:build` puts it.
	ENGINE_LIBRARY_PATH: str({ default: ENGINE_LIBRARY }),
	// The engine's rules (engine/src/Tsundoku.Engine/Rules.cs says what each means and holds the defaults).
	RULE_BASE_MULTIPLIER: rule(),
	RULE_DUE_WINDOW_DAYS: rule(),
	RULE_DAILY_CAP_RATIO: rule(),
	RULE_ESCALATION_STEP: rule(),
	RULE_MULTIPLIER_MAX: rule(),
	RULE_BASE_MIN: rule(),
	RULE_BASE_MAX: rule(),
	RULE_TUNE_STEP: rule(),
	RULE_BANKRUPTCY_FLOOR_RATIO: rule(),
	RULE_BANKRUPTCY_REPLAN_SCALE: rule(),

	VALKEY_URL: url(),
	VALKEY_CONNECT_TIMEOUT_MS: int({ min: 100, default: 2000 }),

	// Signs sessions and tokens; no default, since a shared one would be a known key.
	AUTH_SECRET: str({ minLength: 32 }),
	// Where clients reach the API: the origin in verification links and OAuth callbacks.
	AUTH_BASE_URL: url('http://127.0.0.1:4600'),
	// Closed by default: nobody can register, by password or through Google.
	SIGNUP_ENABLED: bool(false),
	// Both or neither, checked in `assertEnvSafe`.
	GOOGLE_CLIENT_ID: v.optional(v.string()),
	GOOGLE_CLIENT_SECRET: v.optional(v.string()),
	// The only places a native sign-in may send the browser back to.
	NATIVE_REDIRECT_URIS: list('tsundoku://auth/callback'),
	// A native sign-in's browser round trip to Google, and the one-time code that ends it.
	NATIVE_FLOW_TTL_S: int({ min: 60, default: 600 }),
	NATIVE_CODE_TTL_S: int({ min: 10, max: 300, default: 60 }),
	// Sign-in and sign-up attempts per client address: a burst of MAX, refilled over the window.
	AUTH_RATE_LIMIT_MAX: int({ min: 1, default: 5 }),
	AUTH_RATE_LIMIT_WINDOW_S: int({ min: 1, default: 60 }),
	// A rate-limit decision slower than this lets the request through (the limiter fails open).
	RATE_LIMIT_TIMEOUT_MS: int({ min: 10, default: 500 }),
	// A goal's computed state is cached under its last fact seq; the jitter keeps entries written
	// together from expiring together. A cache call slower than the timeout is skipped (fails open).
	// How far a cache entry's lifetime may stray from the ttl, as a share either way. Under 1, so a
	// ttl never reaches 0.
	CACHE_TTL_JITTER_RATIO: ratio(0.15, 0.999999),
	STATE_CACHE_TTL_S: int({ min: 1, default: 3600 }),
	STATE_CACHE_TIMEOUT_MS: int({ min: 10, default: 500 }),
	MAIL_TRANSPORT: oneOfEnv(MAIL_TRANSPORTS, 'log'),
	RESEND_API_KEY: v.optional(v.string()),
	// Resend's shared sender reaches only the account owner's address; a verified domain, anyone.
	MAIL_FROM: filled('Tsundoku <onboarding@resend.dev>'),
	// Local times of the two reminder mails. One later than this (the server was off) is not sent.
	REMINDER_MORNING: clockTime('07:00'),
	REMINDER_EVENING: clockTime('20:00'),
	REMINDER_MAX_LATE_MIN: int({ min: 1, default: 180 }),

	OTEL_SERVICE_NAME: str({ default: 'tsundoku-api' }),
	OBSERVABILITY_LEVEL: oneOfEnv(OBSERVABILITY_LEVELS, DEFAULT_OBSERVABILITY_LEVEL),
	TRACE_SAMPLE_RATIO: ratio(DEFAULT_TRACE_SAMPLE_RATIO),

	// Mounts routes that exist to provoke failures (a slow request); never on in production.
	DEBUG_ROUTES: bool(false),

	// OpenAI-compatible providers, tried in this order; one without a key is left out, and with none
	// AI is off.
	LLM_PRIMARY_BASE_URL: filled('https://api.groq.com/openai/v1'),
	LLM_PRIMARY_API_KEY: v.optional(v.string()),
	LLM_PRIMARY_MODEL: filled('qwen/qwen3.8-27b'),
	LLM_FALLBACK_BASE_URL: filled('https://openrouter.ai/api/v1'),
	LLM_FALLBACK_API_KEY: v.optional(v.string()),
	LLM_FALLBACK_MODEL: filled('google/gemma-4-31b-it:free'),
	LLM_TIMEOUT_MS: int({ min: 1000, default: 60_000 }),
	// A provider failing this often in a row is left alone for the reset time.
	LLM_BREAKER_FAILURES: int({ min: 1, default: 3 }),
	LLM_BREAKER_RESET_MS: int({ min: 1000, default: 60_000 }),
	// AI drafts one user may ask for a day, and how long one may take in all (a video needs reading).
	DRAFT_DAILY_MAX: int({ min: 1, default: 20 }),
	DRAFT_TIMEOUT_MS: int({ min: 1000, default: 300_000 }),
	// Trials: the score that passes (with no criterion at zero), how many follow-up questions the
	// grader asks, attempts one user may start a day, hints a day, and how long a hint is kept.
	// A trial or hint job may take as long as a draft.
	TRIAL_PASS_MARK: int({ min: 1, max: 100, default: 70 }),
	TRIAL_FOLLOWUPS: int({ min: 2, max: 3, default: 3 }),
	TRIAL_DAILY_MAX: int({ min: 1, default: 10 }),
	HELP_DAILY_MAX: int({ min: 1, default: 30 }),
	HELP_TTL_S: int({ min: 60, default: 86_400 }),
	// Videos: the yt-dlp to run, cookies for sites that want a login, the longest taken, how much of a
	// transcript the model is given, and the speech-to-text model (on the primary provider) for one
	// without captions.
	YT_DLP_PATH: str({ default: 'yt-dlp' }),
	YT_DLP_COOKIES: v.optional(v.string()),
	VIDEO_MAX_DURATION_S: int({ min: 1, default: 7200 }),
	TRANSCRIPT_MAX_CHARS: int({ min: 1000, default: 16_000 }),
	// Speech to text runs here, on services/transcriber, when its URL is set (http://host:port/v1);
	// otherwise on the primary provider with SPEECH_MODEL. The key only if the service asks for one.
	SPEECH_BASE_URL: v.optional(url()),
	SPEECH_API_KEY: v.optional(v.string()),
	SPEECH_MODEL: str({ default: 'whisper-large-v3-turbo' }),
});

export type Env = v.InferOutput<typeof Env>;

/**
 * Startup check: the pre-stop wait, the one drain window, the workers' stop and the pools' close
 * must all fit inside the shutdown deadline, since `stop` runs them one after another; and a request's own waits (a
 * readiness probe, a rate-limit decision) must fit inside the request's deadline.
 */
export function assertEnvBudgets(env: Env): void {
	assertNestedBudget(
		'DRAIN_TIMEOUT_MS + PRE_STOP_DELAY_MS',
		env.DRAIN_TIMEOUT_MS + env.PRE_STOP_DELAY_MS,
		env.SHUTDOWN_TIMEOUT_MS,
	);
	// The workers close their pools before the API's own database closes, each bounded by
	// DB_CLOSE_TIMEOUT_S, so it counts twice; their backends are cancelled first.
	assertNestedBudget(
		'PRE_STOP_DELAY_MS + DRAIN_TIMEOUT_MS + WORKER_CANCEL_TIMEOUT_MS + 2 * DB_CLOSE_TIMEOUT_S * 1000',
		env.PRE_STOP_DELAY_MS +
			env.DRAIN_TIMEOUT_MS +
			env.WORKER_CANCEL_TIMEOUT_MS +
			2 * env.DB_CLOSE_TIMEOUT_S * 1000,
		env.SHUTDOWN_TIMEOUT_MS,
	);
	assertNestedBudget(
		'HEALTH_CHECK_TIMEOUT_MS',
		env.HEALTH_CHECK_TIMEOUT_MS,
		env.REQUEST_TIMEOUT_MS,
	);
	assertNestedBudget('RATE_LIMIT_TIMEOUT_MS', env.RATE_LIMIT_TIMEOUT_MS, env.REQUEST_TIMEOUT_MS);
	assertNestedBudget('STATE_CACHE_TIMEOUT_MS', env.STATE_CACHE_TIMEOUT_MS, env.REQUEST_TIMEOUT_MS);
	assertNestedBudget(
		'FOLD_TIMEOUT_MS + WORKER_KILL_GRACE_MS',
		env.FOLD_TIMEOUT_MS + env.WORKER_KILL_GRACE_MS,
		env.REQUEST_TIMEOUT_MS,
	);
	// Worst case: every pool full, plus a control connection (it carries cancels) for the API and
	// for each worker.
	const connections = env.WORKER_POOL_SIZE * (env.WORKER_DB_POOL_MAX + 1) + env.DB_POOL_MAX + 2;
	if (connections > env.DB_MAX_CONNECTIONS) {
		throw new Error(
			'Invalid environment configuration:\n  ' +
				`WORKER_POOL_SIZE * (WORKER_DB_POOL_MAX + 1) + DB_POOL_MAX + 2 = ${connections} ` +
				`is more than DB_MAX_CONNECTIONS=${env.DB_MAX_CONNECTIONS}.`,
		);
	}
}

// Each rule's setting, by the engine's name for the rule.
const RULE_SETTINGS = {
	baseMultiplier: 'RULE_BASE_MULTIPLIER',
	dueWindowDays: 'RULE_DUE_WINDOW_DAYS',
	dailyCapRatio: 'RULE_DAILY_CAP_RATIO',
	escalationStep: 'RULE_ESCALATION_STEP',
	multiplierMax: 'RULE_MULTIPLIER_MAX',
	baseMin: 'RULE_BASE_MIN',
	baseMax: 'RULE_BASE_MAX',
	tuneStep: 'RULE_TUNE_STEP',
	bankruptcyFloorRatio: 'RULE_BANKRUPTCY_FLOOR_RATIO',
	bankruptcyReplanScale: 'RULE_BANKRUPTCY_REPLAN_SCALE',
} as const satisfies Record<string, keyof Env>;

/** The rules the deployment overrides: each `RULE_*` key that is set, by the engine's name. */
export function rulesFromEnv(env: Env): RuleOverrides {
	return Object.fromEntries(
		Object.entries(RULE_SETTINGS).flatMap(([rule, key]) =>
			env[key] === undefined ? [] : [[rule, env[key]]],
		),
	);
}

/** The configured LLM providers, in the order they are tried. */
export function llmProviders(env: Env): LlmProvider[] {
	return (['PRIMARY', 'FALLBACK'] as const).flatMap((which) => {
		const apiKey = env[`LLM_${which}_API_KEY`];
		const baseUrl = env[`LLM_${which}_BASE_URL`];
		return apiKey
			? [{ name: which.toLowerCase(), baseUrl, apiKey, model: env[`LLM_${which}_MODEL`] }]
			: [];
	});
}

/** Where speech goes: the local transcriber when one is set, else the primary AI provider. */
export function speechProvider(env: Env): LlmProvider | undefined {
	if (env.SPEECH_BASE_URL) {
		const apiKey = env.SPEECH_API_KEY ?? '';
		return { name: 'speech', baseUrl: env.SPEECH_BASE_URL, apiKey, model: env.SPEECH_MODEL };
	}
	const [primary] = llmProviders(env);
	return primary && { ...primary, model: env.SPEECH_MODEL };
}

/** Startup check: settings that are fine on a laptop and wrong in production. */
export function assertEnvSafe(env: Env): void {
	if (env.DEBUG_ROUTES && env.NODE_ENV === 'production') {
		throw new Error(
			'Invalid environment configuration:\n  DEBUG_ROUTES=true is not allowed when NODE_ENV=production.',
		);
	}
	if (!env.GOOGLE_CLIENT_ID !== !env.GOOGLE_CLIENT_SECRET) {
		throw new Error(
			'Invalid environment configuration:\n  GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together.',
		);
	}
	if (env.MAIL_TRANSPORT === 'resend' && !env.RESEND_API_KEY) {
		throw new Error(
			'Invalid environment configuration:\n  MAIL_TRANSPORT=resend needs RESEND_API_KEY.',
		);
	}
	// The log mailer writes verification links into the log: fine on a laptop, a leak in production.
	if (env.MAIL_TRANSPORT === 'log' && env.NODE_ENV === 'production') {
		throw new Error(
			'Invalid environment configuration:\n  MAIL_TRANSPORT=log is not allowed when NODE_ENV=production.',
		);
	}
}
