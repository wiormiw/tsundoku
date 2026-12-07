import { Container } from '@inferdi/inferdi';
import { BunSqlDatabase } from '@tsundoku/db';
import { Lifecycle } from '@tsundoku/lib/lifecycle';
import { Singleflight } from '@tsundoku/lib/singleflight';
import { createLogger } from '@tsundoku/lib/log';
import { Telemetry } from '@tsundoku/lib/telemetry';
import { systemClock, type Clock } from '@tsundoku/lib/time';
import { llmProviders, rulesFromEnv, speechProvider, type Env } from '#src/bootstrap/config.ts';
import { createAuth } from '#src/infra/auth.ts';
import { createAuthCodeStore } from '#src/infra/auth-codes.ts';
import { createEngine } from '#src/infra/engine.ts';
import { JOB_KEY_PREFIX, JobRunner } from '#src/infra/job-runner.ts';
import { LoadShedder } from '#src/infra/load-shedder.ts';
import { createLlm } from '#src/infra/llm.ts';
import { createLogMailer, createResendMailer } from '#src/infra/mailer.ts';
import {
	AUTH_RATE_LIMIT_PREFIX,
	createRateLimitStore,
	DRAFT_RATE_LIMIT_PREFIX,
	TRIAL_RATE_LIMIT_PREFIX,
	HELP_RATE_LIMIT_PREFIX,
} from '#src/infra/rate-limit.ts';
import { createTranscripts } from '#src/infra/transcripts.ts';
import { createStateCache, stateCachePrefix } from '#src/infra/state-cache.ts';
import { RealtimeHub } from '#src/infra/realtime-hub.ts';
import { createTicketStore } from '#src/infra/realtime-tickets.ts';
import { createHintStore } from '#src/infra/hints.ts';
import { RuntimeMetrics } from '#src/infra/runtime-metrics.ts';
import { Valkey } from '#src/infra/valkey.ts';
import { WorkerPool } from '#src/infra/worker-pool.ts';

/**
 * The composition root: the only place that constructs things, and the only file that imports
 * InferDI. Nothing here connects or starts; the runtime resolves in startup order and starts
 * each resource, and disposal releases in reverse.
 */
export function buildContainer(env: Env, clock: Clock = systemClock) {
	// Once: the workers fold under these overrides and the state cache is namespaced by them.
	const rules = rulesFromEnv(env);
	const llm = llmProviders(env);
	return (
		new Container()
			.registerValue('env', env)
			.registerValue('clock', clock)
			.registerFactory('telemetry', () => {
				const telemetry = new Telemetry({
					serviceName: env.OTEL_SERVICE_NAME,
					environment: env.NODE_ENV,
					endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
					protocol: env.OTEL_EXPORTER_OTLP_PROTOCOL,
					metricIntervalMs: env.OTEL_METRIC_INTERVAL_MS,
					level: env.OBSERVABILITY_LEVEL,
					traceSampleRatio: env.TRACE_SAMPLE_RATIO,
				});
				// Before anything records a span, so none is lost to the no-op tracer.
				telemetry.start();
				return telemetry;
			})
			.registerFactory('logger', (c) =>
				createLogger({
					otelLogger: c.get('telemetry').logger,
					level: env.LOG_LEVEL,
					service: env.OTEL_SERVICE_NAME,
					environment: env.NODE_ENV,
				}),
			)
			.registerFactory('lifecycle', (c) => new Lifecycle(c.get('logger')))
			.registerFactory(
				'database',
				(c) =>
					new BunSqlDatabase({
						url: env.DATABASE_URL,
						poolMax: env.DB_POOL_MAX,
						idleTimeoutS: env.DB_IDLE_TIMEOUT_S,
						connectTimeoutS: env.DB_CONNECT_TIMEOUT_S,
						closeTimeoutS: env.DB_CLOSE_TIMEOUT_S,
						maxLifetimeS: env.DB_MAX_LIFETIME_S,
						checkTimeoutMs: env.HEALTH_CHECK_TIMEOUT_MS,
						slowQueryMs: env.DB_SLOW_QUERY_MS,
						limits: {
							statementTimeoutMs: env.DB_STATEMENT_TIMEOUT_MS,
							lockTimeoutMs: env.DB_LOCK_TIMEOUT_MS,
							idleInTransactionTimeoutMs: env.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
						},
						logger: c.get('logger'),
					}),
			)
			.registerFactory(
				'valkey',
				(c) =>
					new Valkey({
						url: env.VALKEY_URL,
						connectTimeoutMs: env.VALKEY_CONNECT_TIMEOUT_MS,
						checkTimeoutMs: env.HEALTH_CHECK_TIMEOUT_MS,
						logger: c.get('logger'),
					}),
			)
			// Not a Resource: it borrows Valkey's command connection.
			.registerFactory('authCodes', (c) => createAuthCodeStore(c.get('valkey')))
			// Not a Resource: it borrows Valkey's command connection.
			.registerFactory('tickets', (c) => createTicketStore(c.get('valkey')))
			// Subscribes on Valkey's subscriber connection when it starts; Valkey closes that connection.
			.registerFactory(
				'realtime',
				(c) =>
					new RealtimeHub({
						valkey: c.get('valkey'),
						maxPerUser: env.WS_MAX_PER_USER,
						logger: c.get('logger'),
					}),
			)
			// Not a Resource either: buckets live in Valkey, shared by every API instance.
			.registerFactory('rateLimit', (c) =>
				createRateLimitStore(c.get('valkey'), {
					prefix: AUTH_RATE_LIMIT_PREFIX,
					logger: c.get('logger'),
					timeoutMs: env.RATE_LIMIT_TIMEOUT_MS,
				}),
			)
			// Not a Resource: the library is loaded on the first call and stays for the process.
			.registerFactory('engine', () => createEngine(env.ENGINE_LIBRARY_PATH))
			// Not a Resource: it borrows Valkey's command connection, and fails open.
			.registerFactory('stateCache', (c) =>
				createStateCache(c.get('valkey'), {
					prefix: stateCachePrefix(c.get('engine').rulesKey(rules)),
					ttlS: env.STATE_CACHE_TTL_S,
					jitterRatio: env.CACHE_TTL_JITTER_RATIO,
					timeoutMs: env.STATE_CACHE_TIMEOUT_MS,
					logger: c.get('logger'),
				}),
			)
			.registerFactory('draftLimit', (c) =>
				createRateLimitStore(c.get('valkey'), {
					prefix: DRAFT_RATE_LIMIT_PREFIX,
					logger: c.get('logger'),
					timeoutMs: env.RATE_LIMIT_TIMEOUT_MS,
				}),
			)
			.registerFactory('trialLimit', (c) =>
				createRateLimitStore(c.get('valkey'), {
					prefix: TRIAL_RATE_LIMIT_PREFIX,
					logger: c.get('logger'),
					timeoutMs: env.RATE_LIMIT_TIMEOUT_MS,
				}),
			)
			.registerFactory('helpLimit', (c) =>
				createRateLimitStore(c.get('valkey'), {
					prefix: HELP_RATE_LIMIT_PREFIX,
					logger: c.get('logger'),
					timeoutMs: env.RATE_LIMIT_TIMEOUT_MS,
				}),
			)
			.registerFactory('hints', (c) => createHintStore(c.get('valkey')))
			.registerFactory('llm', (c) =>
				createLlm({
					providers: llm,
					timeoutMs: env.LLM_TIMEOUT_MS,
					breakerFailures: env.LLM_BREAKER_FAILURES,
					breakerResetMs: env.LLM_BREAKER_RESET_MS,
					logger: c.get('logger'),
				}),
			)
			.registerFactory('transcripts', (c) =>
				createTranscripts({
					ytDlpPath: env.YT_DLP_PATH,
					cookiesPath: env.YT_DLP_COOKIES,
					maxDurationS: env.VIDEO_MAX_DURATION_S,
					speech: speechProvider(env),
					logger: c.get('logger'),
				}),
			)
			// Holds only in-flight folds; shutdown aborts them.
			.registerFactory('flights', (c) => new Singleflight({ lifecycle: c.get('lifecycle').signal }))
			.registerFactory('mailer', (c) =>
				env.MAIL_TRANSPORT === 'resend' && env.RESEND_API_KEY
					? createResendMailer({ apiKey: env.RESEND_API_KEY, from: env.MAIL_FROM })
					: createLogMailer(c.get('logger')),
			)
			// Not a Resource: it holds no connection of its own (it borrows the database's pool).
			.registerFactory('auth', (c) =>
				createAuth({
					database: c.get('database'),
					env,
					mailer: c.get('mailer'),
					rateLimit: c.get('rateLimit'),
					logger: c.get('logger'),
					shutdown: c.get('lifecycle').signal,
				}),
			)
			.registerFactory(
				'workerPool',
				(c) =>
					new WorkerPool({
						size: env.WORKER_POOL_SIZE,
						queueMax: env.WORKER_QUEUE_MAX,
						foldTimeoutMs: env.FOLD_TIMEOUT_MS,
						killGraceMs: env.WORKER_KILL_GRACE_MS,
						startTimeoutMs: env.WORKER_START_TIMEOUT_MS,
						respawnDelayMs: env.WORKER_RESPAWN_DELAY_MS,
						cancelTimeoutMs: env.WORKER_CANCEL_TIMEOUT_MS,
						snapshotSteps: env.FOLD_SNAPSHOT_STEPS,
						// A worker reads nothing from the parent's environment: everything is passed.
						database: {
							url: env.DATABASE_URL,
							poolMax: env.WORKER_DB_POOL_MAX,
							idleTimeoutS: env.DB_IDLE_TIMEOUT_S,
							connectTimeoutS: env.DB_CONNECT_TIMEOUT_S,
							closeTimeoutS: env.DB_CLOSE_TIMEOUT_S,
							maxLifetimeS: env.DB_MAX_LIFETIME_S,
							limits: {
								statementTimeoutMs: env.DB_STATEMENT_TIMEOUT_MS,
								lockTimeoutMs: env.DB_LOCK_TIMEOUT_MS,
								idleInTransactionTimeoutMs: env.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
							},
						},
						rules,
						engineLibraryPath: env.ENGINE_LIBRARY_PATH,
						control: c.get('database').control,
						logger: c.get('logger'),
					}),
			)
			.registerFactory(
				'jobs',
				(c) =>
					new JobRunner({
						database: c.get('database'),
						lifecycle: c.get('lifecycle'),
						logger: c.get('logger'),
						url: env.VALKEY_URL,
						connectTimeoutMs: env.VALKEY_CONNECT_TIMEOUT_MS,
						prefix: JOB_KEY_PREFIX,
						concurrency: env.JOB_CONCURRENCY,
						attempts: env.JOB_ATTEMPTS,
						backoffMs: env.JOB_BACKOFF_MS,
						timeouts: {
							'progress.recompute': env.JOB_TIMEOUT_MS,
							'plan.draft': env.DRAFT_TIMEOUT_MS,
							'reminder.send': env.JOB_TIMEOUT_MS,
							'trial.followups': env.DRAFT_TIMEOUT_MS,
							'trial.grade': env.DRAFT_TIMEOUT_MS,
							'help.hint': env.DRAFT_TIMEOUT_MS,
						},
						pollMs: env.OUTBOX_POLL_MS,
						batch: env.OUTBOX_BATCH,
						leaseS: env.OUTBOX_LEASE_S,
						maxDispatches: env.OUTBOX_MAX_DISPATCHES,
					}),
			)
			.registerFactory(
				'shedder',
				() =>
					new LoadShedder({
						minInFlight: env.SHED_MIN_IN_FLIGHT,
						maxInFlight: env.SHED_MAX_IN_FLIGHT,
						targetLatencyMs: env.SHED_TARGET_LATENCY_MS,
						maxLoopDelayMs: env.SHED_MAX_LOOP_DELAY_MS,
						maxMemoryRatio: env.SHED_MAX_MEMORY_RATIO,
					}),
			)
			.registerFactory('runtimeMetrics', () => new RuntimeMetrics())
	);
}
