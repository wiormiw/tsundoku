import { eq, isNotNull, sql } from 'drizzle-orm';
import type { JobType } from '@tsundoku/contracts';
import { currentTraceparent } from '@tsundoku/lib/tracing';
import { outbox } from './schema/outbox.ts';
import { pgArray } from './sql.ts';
import type { ClaimOptions, ClaimedJob, Executor, NewJob, Tx } from './types.ts';

/**
 * Puts jobs in the outbox, on the caller's transaction: they exist exactly if it commits. A key
 * already waiting is replaced, so a burst costs one job; one already running is followed by another.
 * With `ifAbsent` a waiting job is left as it is, and only one that was given up on is replaced.
 */
export async function enqueueJobs<T extends JobType>(
	tx: Tx,
	jobs: readonly NewJob<T>[],
	ifAbsent = false,
): Promise<void> {
	if (jobs.length === 0) return;
	const traceparent = currentTraceparent() ?? null;
	await tx
		.insert(outbox)
		.values(
			jobs.map(({ availableAt, ...job }) => ({
				...job,
				jobId: Bun.randomUUIDv7(),
				traceparent,
				...(availableAt && { availableAt }),
			})),
		)
		.onConflictDoUpdate({
			target: outbox.key,
			set: {
				jobId: sql`excluded.job_id`,
				type: sql`excluded.type`,
				payload: sql`excluded.payload`,
				traceparent: sql`excluded.traceparent`,
				availableAt: sql`excluded.available_at`,
				dispatches: 0,
				deadAt: null,
				error: null,
			},
			...(ifAbsent && { setWhere: isNotNull(outbox.deadAt) }),
		});
}

/** Takes due rows for `leaseS`; one still here after that is due again. Relays never share a row. */
export async function claimJobs(
	db: Executor,
	{ limit, leaseS }: ClaimOptions,
): Promise<ClaimedJob[]> {
	const rows = await db.execute<ClaimedJob>(sql`
		update outbox set available_at = now() + make_interval(secs => ${leaseS}), dispatches = dispatches + 1
		where key in (
			select key from outbox where dead_at is null and available_at <= now()
			order by available_at limit ${limit} for update skip locked)
		returning job_id as "jobId", type, payload, traceparent, dispatches`);
	return [...rows];
}

/** Gives claimed rows back as they were: the queue could not take them. */
export async function releaseJobs(db: Executor, jobIds: readonly string[]): Promise<void> {
	await db.execute(sql`
		update outbox set available_at = now(), dispatches = dispatches - 1
		where job_id = any(${pgArray(jobIds)}::uuid[])`);
}

/** The job is done. A row enqueued again meanwhile has a new id and stays. */
export async function settleJob(db: Executor, jobId: string): Promise<void> {
	await db.delete(outbox).where(eq(outbox.jobId, jobId));
}

/** Gives up on a job, keeping the row and the reason. */
export async function buryJob(db: Executor, jobId: string, error: string): Promise<void> {
	await db.update(outbox).set({ deadAt: new Date(), error }).where(eq(outbox.jobId, jobId));
}
