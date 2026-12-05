import { setTimeout as sleep } from 'node:timers/promises';
import { RedisClient } from 'bun';
import { metrics } from '@opentelemetry/api';
import { createBunRedisClient, Queue, Worker, type Job } from 'bullmq';
import * as v from 'valibot';
import { JOB_PAYLOADS, type JobType } from '@tsundoku/contracts';
import { buryJob, claimJobs, releaseJobs, settleJob } from '@tsundoku/db';
import { isAbortOf, untilAborted } from '@tsundoku/lib/abort';
import type { Resource } from '@tsundoku/lib/lifecycle';
import type { Logger } from '@tsundoku/lib/log';
import { LATENCY_BUCKETS_S } from '@tsundoku/lib/metrics';
import { withConsumerSpan } from '@tsundoku/lib/tracing';
import type { JobHandlers, JobRunnerOptions } from '#src/infra/types.ts';
import { valkeyClientOptions } from '#src/infra/valkey.ts';

/** The namespace of BullMQ's keys in Valkey. */
export const JOB_KEY_PREFIX = 'jobs';

// Instruments are looked up where they are used: the provider may be registered after import.
const meter = () => metrics.getMeter('tsundoku');
const durations = () =>
	meter().createHistogram('jobs.duration', {
		unit: 's',
		description: 'How long jobs ran, by type and outcome.',
		advice: { explicitBucketBoundaries: LATENCY_BUCKETS_S },
	});

type JobHandler = (payload: unknown, signal: AbortSignal) => ReturnType<JobHandlers[JobType]>;

interface JobData {
	payload: unknown;
	traceparent: string | null;
}

/**
 * Durable jobs: a relay sends due outbox rows to BullMQ, and a worker runs them. Postgres is the
 * record, Valkey only the queue: a row leaves the outbox when its job has finished, so jobs lost
 * with Valkey (it keeps nothing on disk) are sent again after the lease. A job can therefore run
 * more than once, and every handler is idempotent.
 */
export class JobRunner implements Resource {
	readonly name = 'jobs';
	#options: JobRunnerOptions;
	#log: Logger;
	#stop = new AbortController();
	#relay: Promise<void> = Promise.resolve();
	#connections: ReturnType<typeof createBunRedisClient>[] = [];
	#queue: Queue<JobData> | undefined;
	#worker: Worker<JobData> | undefined;

	constructor(options: JobRunnerOptions) {
		this.#options = options;
		this.#log = options.logger.child({ component: 'jobs' });
	}

	/** Starts taking jobs. Never called where `ROLE=api`: nothing connects then. */
	run(handlers: JobHandlers): void {
		const { prefix, concurrency } = this.#options;
		const queue = new Queue<JobData>('jobs', { connection: this.#connect(), prefix });
		const worker = new Worker<JobData>('jobs', (job) => this.#process(handlers, job), {
			connection: this.#connect(),
			prefix,
			concurrency,
		});
		// Without a listener an 'error' event throws. Both reconnect by themselves.
		const warn = (error: Error) => this.#log.warn({ err: error }, 'job queue connection');
		queue.on('error', warn);
		worker.on('error', warn);
		this.#queue = queue;
		this.#worker = worker;
		this.#relay = this.#relayLoop(queue);
	}

	/** Stops sending, then waits for the running jobs; shutdown has already aborted their signals. */
	async drain(signal: AbortSignal): Promise<void> {
		this.#stop.abort();
		try {
			await untilAborted(Promise.all([this.#relay, this.#worker?.close()]), signal);
		} catch (error) {
			// Out of time is not a failed drain: disposal ends what is left, and its rows are sent again.
			if (!isAbortOf(error, signal)) throw error;
		}
	}

	async [Symbol.asyncDispose](): Promise<void> {
		this.#stop.abort();
		await this.#worker?.close(true);
		await this.#queue?.close();
		// Through the adapter: closed under it, it would take the end for a lost connection.
		for (const connection of this.#connections.splice(0)) connection.disconnect();
	}

	#connect() {
		const { url, connectTimeoutMs } = this.#options;
		const connection = createBunRedisClient(
			new RedisClient(url, valkeyClientOptions(connectTimeoutMs)),
		);
		this.#connections.push(connection);
		return connection;
	}

	async #relayLoop(queue: Queue<JobData>): Promise<void> {
		const { signal } = this.#stop;
		while (!signal.aborted) {
			let sent = 0;
			try {
				sent = await this.#dispatch(queue);
			} catch (error) {
				this.#log.warn({ err: error }, 'outbox relay failed; trying again');
			}
			// A full batch means more may be waiting.
			if (sent < this.#options.batch) {
				await sleep(this.#options.pollMs, undefined, { signal }).catch(() => undefined);
			}
		}
	}

	/** Claims due rows and commits before touching Valkey: no row is locked while it answers. */
	async #dispatch(queue: Queue<JobData>): Promise<number> {
		const { database, batch, leaseS, maxDispatches, attempts, backoffMs } = this.#options;
		const claimed = await claimJobs(database.db, { limit: batch, leaseS });
		// Sent and never finished this often, it takes its worker down with it.
		const poison = claimed.filter((job) => job.dispatches > maxDispatches);
		for (const job of poison)
			await this.#bury(job.jobId, job.type, 'sent too often, never finished');
		const due = claimed.filter((job) => job.dispatches <= maxDispatches);
		if (due.length === 0) return claimed.length;
		try {
			await queue.addBulk(
				due.map(({ jobId, type, payload, traceparent }) => ({
					name: type,
					data: { payload, traceparent },
					opts: {
						// A row sent again while its job is still queued is the same job.
						jobId,
						attempts,
						backoff: { type: 'exponential', delay: backoffMs, jitter: 0.5 },
						// The outbox is the record; a kept id would also swallow the next send.
						removeOnComplete: true,
						removeOnFail: true,
					},
				})),
			);
		} catch (error) {
			await releaseJobs(
				database.db,
				due.map((job) => job.jobId),
			);
			throw error;
		}
		return claimed.length;
	}

	async #process(handlers: JobHandlers, job: Job<JobData>): Promise<void> {
		const { database, lifecycle, timeouts, attempts } = this.#options;
		const type = job.name as JobType;
		const signal = lifecycle.linkedSignal(timeouts[type] ?? 0);
		const jobId = job.id!;
		const began = performance.now();
		let outcome = 'failed';
		try {
			const result = await withConsumerSpan(
				`job ${job.name}`,
				job.data.traceparent ?? undefined,
				async () => {
					if (!(job.name in handlers)) throw new Error(`no handler for job ${job.name}`);
					// The payload is the one this type's schema gives; TypeScript cannot tie the two together.
					const handler = handlers[type] as JobHandler;
					return handler(v.parse(JOB_PAYLOADS[type], job.data.payload), signal);
				},
				{ 'tsundoku.job.id': jobId, 'tsundoku.job.attempt': job.attemptsMade + 1 },
				signal,
			);
			if (!result.ok) throw result.error;
			await settleJob(database.db, jobId);
			outcome = 'done';
		} catch (error) {
			// Cut off by shutdown is not a failure of the job: its row is sent again after the lease.
			if (job.attemptsMade + 1 >= attempts && !lifecycle.signal.aborted) {
				await this.#bury(jobId, job.name, String(error));
			}
			throw error;
		} finally {
			const seconds = (performance.now() - began) / 1000;
			durations().record(seconds, { type: job.name, outcome });
		}
	}

	async #bury(jobId: string, type: string, reason: string): Promise<void> {
		meter().createCounter('jobs.dead', { description: 'Jobs given up on.' }).add(1, { type });
		this.#log.error({ jobId, type, reason }, 'job given up on; its outbox row is kept');
		await buryJob(this.#options.database.db, jobId, reason);
	}
}
