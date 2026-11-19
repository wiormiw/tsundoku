import { SQL } from 'bun';
import { metrics } from '@opentelemetry/api';
import { drizzle } from 'drizzle-orm/bun-sql';
import { isAbortOf } from '@tsundoku/lib/abort';
import type { HealthResult, Resource } from '@tsundoku/lib/lifecycle';
import type { Logger } from '@tsundoku/lib/log';
import { LATENCY_BUCKETS_S } from '@tsundoku/lib/metrics';
import { tracedChild, traced } from '@tsundoku/lib/tracing';
import { relations } from './relations.ts';

export interface DatabaseOptions {
	url: string;
	poolMax: number;
	idleTimeoutS: number;
	connectTimeoutS: number;
	/** How long disposal waits for in-flight queries before closing connections. */
	closeTimeoutS: number;
	/** Queries slower than this are logged at warn, with operation and duration only. */
	slowQueryMs: number;
	/**
	 * Server-side limits, set on every connection. Postgres cancels the statement and frees the
	 * connection. Omitted for scripts, which may legitimately run long.
	 */
	limits?: {
		statementTimeoutMs: number;
		lockTimeoutMs: number;
		idleInTransactionTimeoutMs: number;
	};
	logger: Logger;
}

const connect = (sql: SQL) => drizzle({ client: sql, relations });

export type Db = ReturnType<typeof connect>;
/** Drizzle's transaction handle. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** The pool or an open transaction. */
export type Executor = Db | Tx;

const duration = () =>
	metrics.getMeter('tsundoku').createHistogram('db.client.operation.duration', {
		unit: 's',
		description: 'Duration of database client operations.',
		// Seconds-scale buckets: the SDK default boundaries are milliseconds, so every sample would land
		// in the first bucket and the quantiles would be meaningless.
		advice: { explicitBucketBoundaries: LATENCY_BUCKETS_S },
	});

/** A health check that waits longer than this is already a failed one. */
const CHECK_TIMEOUT_MS = 1000;

export class BunSqlDatabase implements Resource {
	readonly name = 'database';
	#sql: SQL;
	#db: Db;
	#options: DatabaseOptions;
	#log: Logger;
	#host: string;
	#duration = duration();
	#disposal: Promise<void> | undefined;

	/** Opens a pool object. Nothing connects until the first query; `start` fails fast. */
	static create(options: DatabaseOptions): BunSqlDatabase {
		const sql = new SQL({
			url: options.url,
			max: options.poolMax,
			// Infrastructure closes idle connections without telling the client; recycle first.
			idleTimeout: options.idleTimeoutS,
			maxLifetime: 60 * 30,
			connectionTimeout: options.connectTimeoutS,
			...(options.limits && {
				connection: {
					statement_timeout: options.limits.statementTimeoutMs,
					lock_timeout: options.limits.lockTimeoutMs,
					idle_in_transaction_session_timeout: options.limits.idleInTransactionTimeoutMs,
				},
			}),
		});
		return new BunSqlDatabase(sql, options);
	}

	constructor(sql: SQL, options: DatabaseOptions) {
		this.#sql = sql;
		this.#db = connect(sql);
		this.#options = options;
		this.#log = options.logger.child({ component: 'db' });
		this.#host = URL.canParse(options.url) ? new URL(options.url).hostname : 'unknown';
	}

	get db(): Db {
		return this.#db;
	}

	get sql(): SQL {
		return this.#sql;
	}

	/** Proves the connection works. It does not prove the schema is migrated. */
	async start(signal: AbortSignal): Promise<void> {
		try {
			await this.run(this.#sql`SELECT 1`, signal, 'select');
		} catch (error) {
			if (isAbortOf(error, signal)) throw error;
			this.#log.error({ err: error }, 'database unreachable');
			throw new Error('database unreachable', { cause: error });
		}
	}

	async check(signal: AbortSignal): Promise<HealthResult> {
		if (this.#disposal) return { ok: false, detail: 'database closed' };
		// A saturated pool queues the query behind busy connections, so the check bounds its own wait.
		const limit = AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]);
		try {
			await this.#execute(this.#sql`SELECT 1`, limit, 'select', tracedChild);
			return { ok: true };
		} catch (error) {
			return { ok: false, detail: error instanceof Error ? error.message : String(error) };
		}
	}

	/**
	 * Runs a query under `signal`: an abort cancels it server-side and rejects with the signal's
	 * reason. A Bun query is lazy, so one aborted beforehand is never sent. Bun exposes no query
	 * text, so the caller names the `operation` (the SQL's first keyword) for spans and metrics.
	 */
	run<T>(query: SQL.Query<T>, signal: AbortSignal, operation = 'query'): Promise<T> {
		return this.#execute(query, signal, operation, traced);
	}

	// `span` is `traced`, or `tracedChild` for probes that must not start a trace of their own.
	async #execute<T>(
		query: SQL.Query<T>,
		signal: AbortSignal,
		operation: string,
		span: typeof traced,
	): Promise<T> {
		signal.throwIfAborted();
		const attributes = {
			'db.system.name': 'postgresql',
			'db.operation.name': operation,
			'server.address': this.#host,
		};
		const began = performance.now();
		try {
			return await span(
				'db.query',
				attributes,
				async () => {
					const cancel = () => void query.cancel();
					signal.addEventListener('abort', cancel, { once: true });
					try {
						return await query;
					} catch (error) {
						if (signal.aborted) throw signal.reason;
						throw error;
					} finally {
						signal.removeEventListener('abort', cancel);
					}
				},
				{ signal },
			);
		} finally {
			const elapsedMs = performance.now() - began;
			this.#duration.record(elapsedMs / 1000, attributes);
			// Operation and duration only: parameters can hold personal data.
			if (elapsedMs > this.#options.slowQueryMs) {
				this.#log.warn({ operation, durationMs: Math.round(elapsedMs) }, 'slow query');
			}
		}
	}

	[Symbol.asyncDispose](): Promise<void> {
		this.#disposal ??= (async () => {
			await this.#sql.close({ timeout: this.#options.closeTimeoutS });
			this.#log.info('connection pool closed');
		})();
		return this.#disposal;
	}
}
