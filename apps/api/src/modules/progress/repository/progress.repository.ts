import { and, desc, eq, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { Uuid } from '@tsundoku/contracts';
import { fact, goal, type Tx } from '@tsundoku/db';
import type { RunningGoal } from '#src/modules/progress/progress.types.ts';

/**
 * The goal's highest fact seq, as decimal text; undefined when the user has no fact of it (a goal
 * that is not theirs, or whose id is not one: row-level security hides the rows, and the filter
 * says it again). A goal always has its `goal.created` fact, so none means no goal.
 */
export async function goalLastSeq(
	tx: Tx,
	userId: string,
	goalId: string,
): Promise<string | undefined> {
	if (!v.is(Uuid, goalId)) return undefined;
	const [row] = await tx
		.select({ lastSeq: sql<string | null>`max(${fact.seq})::text` })
		.from(fact)
		.where(and(eq(fact.userId, userId), eq(fact.goalId, goalId)));
	return row?.lastSeq ?? undefined;
}

/** The goal's timezone; undefined for a goal that is not the user's, or whose id is not one. */
export async function goalTimezone(
	tx: Tx,
	userId: string,
	goalId: string,
): Promise<string | undefined> {
	if (!v.is(Uuid, goalId)) return undefined;
	const [row] = await tx
		.select({ timezone: goal.timezone })
		.from(goal)
		.where(and(eq(goal.id, goalId), eq(goal.userId, userId)));
	return row?.timezone;
}

/** The user's running goals, oldest first. */
export async function runningGoals(tx: Tx, userId: string): Promise<RunningGoal[]> {
	return tx
		.select({ id: goal.id, title: goal.title, timezone: goal.timezone })
		.from(goal)
		.where(and(eq(goal.userId, userId), eq(goal.status, 'running')))
		.orderBy(goal.createdAt, desc(goal.id));
}

/**
 * What was logged per activity between two instants (`from` included, `to` excluded): the goal's
 * local day, which the caller bounds. A sum in SQL, so a day of logs is never loaded.
 */
export async function loggedBetween(
	tx: Tx,
	userId: string,
	goalId: string,
	from: Date,
	to: Date,
): Promise<Map<string, number>> {
	const rows = await tx.execute<{ activity_id: string; total: number }>(sql`
		select data->>'activityId' as activity_id, sum((data->>'amount')::float8) as total
		from fact
		where user_id = ${userId}::uuid and goal_id = ${goalId}::uuid and type = 'activity.logged'
			and occurred_at >= ${from.toISOString()}::timestamptz
			and occurred_at < ${to.toISOString()}::timestamptz
		group by 1`);
	return new Map(rows.map((r) => [r.activity_id, Number(r.total)]));
}

/** The timezone of a goal that is running; undefined for any other, or when it is gone. */
export async function runningTimezone(
	tx: Tx,
	userId: string,
	goalId: string,
): Promise<string | undefined> {
	const [row] = await tx
		.select({ timezone: goal.timezone })
		.from(goal)
		.where(and(eq(goal.id, goalId), eq(goal.userId, userId), eq(goal.status, 'running')));
	return row?.timezone;
}
