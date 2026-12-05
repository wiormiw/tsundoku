import { and, eq, gte, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { Uuid } from '@tsundoku/contracts';
import {
	DEFAULT_TIMEZONE,
	area,
	fact,
	goal,
	userSettings,
	type GoalRow,
	type Tx,
} from '@tsundoku/db';

/**
 * Serialises a user's goal creation: the count of active areas and the insert that follows it must
 * not interleave with another create's, or two of them can each see room for the other's areas.
 * Transaction-scoped, so commit or rollback releases it.
 */
export async function lockGoalCreation(tx: Tx, userId: string): Promise<void> {
	await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`goals:${userId}`}::text))`);
}

/** The user's timezone setting; the column default when sign-up's hook never made the row. */
export async function readTimezone(tx: Tx, userId: string): Promise<string> {
	const [row] = await tx
		.select({ timezone: userSettings.timezone })
		.from(userSettings)
		.where(eq(userSettings.userId, userId));
	return row?.timezone ?? DEFAULT_TIMEZONE;
}

/**
 * The user's goal, locked for the transaction when `lock` is set; undefined for a goal that is not
 * theirs, or whose id is not one.
 */
export async function findGoal(
	tx: Tx,
	userId: string,
	goalId: string,
	lock = false,
): Promise<GoalRow | undefined> {
	if (!v.is(Uuid, goalId)) return undefined;
	const query = tx
		.select()
		.from(goal)
		.where(and(eq(goal.id, goalId), eq(goal.userId, userId)));
	const [row] = await (lock ? query.for('update') : query);
	return row;
}

/** The ids of a goal's areas, in the order they were given. */
export async function areaIdsOf(tx: Tx, userId: string, goalId: string): Promise<string[]> {
	const rows = await tx
		.select({ id: area.id })
		.from(area)
		.where(and(eq(area.userId, userId), eq(area.goalId, goalId)))
		.orderBy(area.position);
	return rows.map((r) => r.id);
}

/** Whether the goal was prolonged since `from`: a decision made today is not in its state yet. */
export async function prolongedSince(
	tx: Tx,
	userId: string,
	goalId: string,
	from: Date,
): Promise<boolean> {
	const rows = await tx
		.select({ id: fact.id })
		.from(fact)
		.where(
			and(
				eq(fact.userId, userId),
				eq(fact.goalId, goalId),
				eq(fact.type, 'retro.prolonged'),
				gte(fact.occurredAt, from),
			),
		)
		.limit(1);
	return rows.length > 0;
}
