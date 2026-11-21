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
import { DEFAULT_RULES, type Rules } from '@tsundoku/engines/rules';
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

// A non-negative decimal, for the engine's rule numbers (`int` can't express 1.25).
const decimal = (fallback: number) =>
	v.pipe(
		v.optional(v.string(), String(fallback)),
		v.transform(Number),
		v.number('must be a number'),
		v.minValue(0, 'must be at least 0'),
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
	ROLE: oneOfEnv(['api', 'worker', 'all'], 'all'),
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

	// The engine's rules (packages/engines/src/rules.ts says what each means).
	RULE_BASE_MULTIPLIER: decimal(DEFAULT_RULES.baseMultiplier),
	RULE_DUE_WINDOW_DAYS: int({ min: 0, default: DEFAULT_RULES.dueWindowDays }),
	RULE_DAILY_CAP_RATIO: decimal(DEFAULT_RULES.dailyCapRatio),
	RULE_ESCALATION_STEP: decimal(DEFAULT_RULES.escalationStep),
	RULE_MULTIPLIER_MAX: decimal(DEFAULT_RULES.multiplierMax),
	RULE_BASE_MIN: decimal(DEFAULT_RULES.baseMin),
	RULE_BASE_MAX: decimal(DEFAULT_RULES.baseMax),
	RULE_TUNE_STEP: decimal(DEFAULT_RULES.tuneStep),
	RULE_BANKRUPTCY_FLOOR_RATIO: decimal(DEFAULT_RULES.bankruptcyFloorRatio),
	RULE_BANKRUPTCY_REPLAN_SCALE: decimal(DEFAULT_RULES.bankruptcyReplanScale),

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

	OTEL_SERVICE_NAME: str({ default: 'tsundoku-api' }),
	OBSERVABILITY_LEVEL: oneOfEnv(OBSERVABILITY_LEVELS, DEFAULT_OBSERVABILITY_LEVEL),
	TRACE_SAMPLE_RATIO: ratio(DEFAULT_TRACE_SAMPLE_RATIO),

	// Mounts routes that exist to provoke failures (a slow request); never on in production.
	DEBUG_ROUTES: bool(false),

	// Unused until the LLM slice; declared so the keys are documented and validated as strings.
	LLM_PRIMARY_BASE_URL: v.optional(v.string()),
	LLM_PRIMARY_API_KEY: v.optional(v.string()),
	LLM_PRIMARY_MODEL: v.optional(v.string()),
	LLM_FALLBACK_BASE_URL: v.optional(v.string()),
	LLM_FALLBACK_API_KEY: v.optional(v.string()),
	LLM_FALLBACK_MODEL: v.optional(v.string()),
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

/** The engine's rules as configured: each `RULE_*` key, defaulting to `DEFAULT_RULES`. */
export function rulesFromEnv(env: Env): Rules {
	return {
		baseMultiplier: env.RULE_BASE_MULTIPLIER,
		dueWindowDays: env.RULE_DUE_WINDOW_DAYS,
		dailyCapRatio: env.RULE_DAILY_CAP_RATIO,
		escalationStep: env.RULE_ESCALATION_STEP,
		multiplierMax: env.RULE_MULTIPLIER_MAX,
		baseMin: env.RULE_BASE_MIN,
		baseMax: env.RULE_BASE_MAX,
		tuneStep: env.RULE_TUNE_STEP,
		bankruptcyFloorRatio: env.RULE_BANKRUPTCY_FLOOR_RATIO,
		bankruptcyReplanScale: env.RULE_BANKRUPTCY_REPLAN_SCALE,
	};
}

/** Startup check: settings that are fine on a laptop and wrong in production. */
export function assertEnvSafe(env: Env): void {
	assertRulesCoherent(rulesFromEnv(env));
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
	// The log mailer writes verification links into the log: fine on a laptop, a leak in production.
	if (env.MAIL_TRANSPORT === 'log' && env.NODE_ENV === 'production') {
		throw new Error(
			'Invalid environment configuration:\n  MAIL_TRANSPORT=log is not allowed when NODE_ENV=production.',
		);
	}
}

/** The rules must order the way the engine assumes, or multipliers and floors go nonsensical. */
function assertRulesCoherent(rules: Rules): void {
	const problems: string[] = [];
	if (!(rules.baseMin <= rules.baseMultiplier && rules.baseMultiplier <= rules.baseMax)) {
		problems.push('RULE_BASE_MIN <= RULE_BASE_MULTIPLIER <= RULE_BASE_MAX');
	}
	if (!(rules.baseMax <= rules.multiplierMax))
		problems.push('RULE_BASE_MAX <= RULE_MULTIPLIER_MAX');
	if (!(rules.bankruptcyReplanScale > 0 && rules.bankruptcyReplanScale <= 1)) {
		problems.push('0 < RULE_BANKRUPTCY_REPLAN_SCALE <= 1');
	}
	if (!(rules.dailyCapRatio >= 1)) problems.push('RULE_DAILY_CAP_RATIO >= 1');
	if (problems.length > 0) {
		throw new Error(
			`Invalid environment configuration:\n  rules must satisfy ${problems.join('; ')}.`,
		);
	}
}
