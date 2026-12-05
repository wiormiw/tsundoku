import { and, asc, desc, eq, gt, gte, lt, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { FactIdTaken } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import { Fact, GoalStateView } from '@tsundoku/contracts';
import { enqueueJobs } from './outbox.ts';
import { fact, goalSnapshot, userSeq } from './schema/facts.ts';
import { first, one, pgArray } from './sql.ts';
import type { AppendResult, GoalSnapshotRow, NewFact, Tx, UnreadableSnapshot } from './types.ts';

/**
 * Takes the user's log lock: a no-op bump of the `user_seq` row, held to the end of the
 * transaction. Whoever holds it is the only writer of the user's log, so what a transaction reads
 * after taking it cannot change under it. Idempotent, and creates the row for a new user.
 */
export async function lockUserLog(tx: Tx, userId: string): Promise<void> {
	await tx
		.insert(userSeq)
		.values({ userId, lastSeq: 0n })
		.onConflictDoUpdate({ target: userSeq.userId, set: { lastSeq: sql`${userSeq.lastSeq} + 0` } });
}

/**
 * Appends facts for one user, giving each the next `seq` in input order. Idempotent by id: a known
 * id is skipped and reported. The no-op bump of `user_seq` takes its row lock first, so two
 * concurrent appends are serialized and neither sees a stale view of what is already logged.
 * `FactIdTaken` is returned when an id belongs to another user (row-level security hides it from
 * the pre-check, so it surfaces at the insert); the caller's `asUser` then rolls the whole append
 * back, the `user_seq` bump with it.
 */
export async function appendFacts(
	tx: Tx,
	userId: string,
	facts: readonly NewFact[],
): Promise<Result<AppendResult, FactIdTaken>> {
	await lockUserLog(tx, userId);
	const existing = new Set(
		(
			await tx.execute<{ id: string }>(
				sql`select id from fact where user_id = ${userId}::uuid
					and id = any(${pgArray(facts.map((f) => f.id))}::uuid[])`,
			)
		).map((r) => r.id),
	);
	const duplicates: string[] = [];
	const fresh: NewFact[] = [];
	for (const f of facts) {
		if (existing.has(f.id)) duplicates.push(f.id);
		else {
			existing.add(f.id);
			fresh.push(f);
		}
	}
	if (fresh.length === 0) return ok({ appended: [], duplicates });

	const bumped = await tx
		.update(userSeq)
		.set({ lastSeq: sql`${userSeq.lastSeq} + ${fresh.length}` })
		.where(eq(userSeq.userId, userId))
		.returning({ lastSeq: userSeq.lastSeq });
	// An update through a SQL expression returns the driver's raw value, not the column's bigint.
	const firstSeq = BigInt(one(bumped, 'user_seq row').lastSeq) - BigInt(fresh.length) + 1n;
	const appended = fresh.map((f, i) => ({ id: f.id, seq: String(firstSeq + BigInt(i)) }));
	const inserted = await tx
		.insert(fact)
		.values(
			fresh.map((f, i) => ({
				id: f.id,
				userId,
				goalId: f.goalId,
				seq: firstSeq + BigInt(i),
				type: f.type,
				v: f.v,
				occurredAt: new Date(f.occurredAt),
				data: f.data,
			})),
		)
		.onConflictDoNothing({ target: fact.id })
		.returning({ id: fact.id });
	// RLS hides other users' facts from the check above, so an id one of them owns surfaces here.
	// The caller's transaction rolls back on err, taking the bump with it.
	const written = new Set(inserted.map((r) => r.id));
	const taken = fresh.map((f) => f.id).filter((id) => !written.has(id));
	if (taken.length > 0) return err(new FactIdTaken(undefined, { details: { ids: taken } }));
	// Here, so no writer of facts can forget it: each goal that changed is folded again.
	const goalIds = new Set(fresh.flatMap((f) => (f.goalId === null ? [] : [f.goalId])));
	await enqueueJobs(
		tx,
		[...goalIds].map((goalId) => ({
			key: `recompute:${goalId}`,
			type: 'progress.recompute' as const,
			payload: { userId, goalId },
		})),
	);
	return ok({ appended, duplicates });
}

/** Which of `ids` the user already has as facts (filtered by user, and hidden by row-level security besides). */
export async function knownFactIds(
	tx: Tx,
	userId: string,
	ids: readonly string[],
): Promise<Set<string>> {
	if (ids.length === 0) return new Set();
	const rows = await tx.execute<{ id: string }>(
		sql`select id from fact where user_id = ${userId}::uuid and id = any(${pgArray(ids)}::uuid[])`,
	);
	return new Set(rows.map((r) => r.id));
}

/** The user's highest seq as decimal text; "0" before their first fact. */
export async function lastSeqOf(tx: Tx, userId: string): Promise<string> {
	const [row] = await tx
		.select({ lastSeq: userSeq.lastSeq })
		.from(userSeq)
		.where(eq(userSeq.userId, userId));
	return row === undefined ? '0' : String(row.lastSeq);
}

type FactRow = typeof fact.$inferSelect;

function toFact(r: FactRow): Fact {
	return v.parse(Fact, {
		id: r.id,
		goalId: r.goalId,
		seq: String(r.seq),
		type: r.type,
		v: r.v,
		occurredAt: r.occurredAt.toISOString(),
		receivedAt: r.receivedAt.toISOString(),
		data: r.data,
	});
}

/**
 * The user's facts with a seq above `since`, ascending, at most `limit`: a keyset page, so a
 * concurrent append never shifts it (a new fact has a higher seq than any page already read).
 */
export async function factsAfter(
	tx: Tx,
	userId: string,
	since: string,
	limit: number,
): Promise<Fact[]> {
	const rows = await tx
		.select()
		.from(fact)
		.where(and(eq(fact.userId, userId), gt(fact.seq, BigInt(since))))
		.orderBy(asc(fact.seq))
		.limit(limit);
	return rows.map(toFact);
}

/**
 * A goal's facts in fold order (`occurred_at`, then `seq`), from `fromInstant` when given. They are
 * selected by time, not seq: a late fact has a high seq but an early day (fold-semantics, Ruling B).
 */
export async function loadGoalFacts(
	tx: Tx,
	userId: string,
	goalId: string,
	fromInstant?: string,
): Promise<Fact[]> {
	const rows = await tx
		.select()
		.from(fact)
		.where(
			and(
				eq(fact.userId, userId),
				eq(fact.goalId, goalId),
				fromInstant === undefined ? undefined : gte(fact.occurredAt, new Date(fromInstant)),
			),
		)
		.orderBy(asc(fact.occurredAt), asc(fact.seq));
	return rows.map(toFact);
}

/** Whether a fact before `beforeInstant` arrived after `lastSeq`: a snapshot at that seq is stale. */
export async function lateFactExists(
	tx: Tx,
	userId: string,
	goalId: string,
	beforeInstant: string,
	lastSeq: string,
): Promise<boolean> {
	const rows = await tx
		.select({ id: fact.id })
		.from(fact)
		.where(
			and(
				eq(fact.userId, userId),
				eq(fact.goalId, goalId),
				lt(fact.occurredAt, new Date(beforeInstant)),
				gt(fact.seq, BigInt(lastSeq)),
			),
		)
		.limit(1);
	return rows.length > 0;
}

type SnapshotRow = typeof goalSnapshot.$inferSelect;

async function snapshotRowBefore(
	tx: Tx,
	goalId: string,
	date: string,
): Promise<SnapshotRow | undefined> {
	return first(
		await tx
			.select()
			.from(goalSnapshot)
			.where(and(eq(goalSnapshot.goalId, goalId), lt(goalSnapshot.date, date)))
			.orderBy(desc(goalSnapshot.date))
			.limit(1),
	);
}

const withState = (row: SnapshotRow, state: GoalStateView): GoalSnapshotRow => ({
	goalId: row.goalId,
	userId: row.userId,
	date: row.date,
	lastSeq: String(row.lastSeq),
	state,
});

/** The latest snapshot of a goal for a day before `date`, or undefined; one that does not parse throws. */
export async function latestSnapshotBefore(
	tx: Tx,
	goalId: string,
	date: string,
): Promise<GoalSnapshotRow | undefined> {
	const row = await snapshotRowBefore(tx, goalId, date);
	return row && withState(row, v.parse(GoalStateView, row.state));
}

/**
 * Like `latestSnapshotBefore`, but a snapshot whose state no longer parses (written by older code)
 * is reported to `onUnreadable` and passed over for the one before it: it is a cache, so an
 * unreadable one is as good as stale. Never throws for a bad snapshot.
 */
export async function latestReadableSnapshotBefore(
	tx: Tx,
	goalId: string,
	date: string,
	onUnreadable?: (found: UnreadableSnapshot) => void,
): Promise<GoalSnapshotRow | undefined> {
	for (let before = date; ;) {
		const row = await snapshotRowBefore(tx, goalId, before);
		if (row === undefined) return undefined;
		const parsed = v.safeParse(GoalStateView, row.state);
		if (parsed.success) return withState(row, parsed.output);
		onUnreadable?.({ goalId, date: row.date });
		before = row.date;
	}
}

/** Writes snapshots, replacing the one already stored for the same goal and day. */
export async function upsertSnapshots(tx: Tx, rows: readonly GoalSnapshotRow[]): Promise<void> {
	if (rows.length === 0) return;
	await tx
		.insert(goalSnapshot)
		.values(rows.map((r) => ({ ...r, lastSeq: BigInt(r.lastSeq) })))
		.onConflictDoUpdate({
			target: [goalSnapshot.goalId, goalSnapshot.date],
			set: {
				userId: sql`excluded.user_id`,
				lastSeq: sql`excluded.last_seq`,
				state: sql`excluded.state`,
			},
		});
}
