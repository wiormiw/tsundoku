import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { OPEN_ATTEMPT_STATES, type TrialAttemptState } from '@tsundoku/contracts';
import { milestoneHelp, trialAttempt, userSettings, type Tx } from '@tsundoku/db';
import type { AttemptRow } from '#src/modules/trials/trials.types.ts';

/** Whether the user lets AI work for them; the column default when they have no settings row. */
export async function aiAllowed(tx: Tx, userId: string): Promise<boolean> {
	const [row] = await tx
		.select({ llmEnabled: userSettings.llmEnabled })
		.from(userSettings)
		.where(eq(userSettings.userId, userId));
	return row?.llmEnabled ?? true;
}

/** A goal's attempts, newest first. */
export function attemptsOf(tx: Tx, userId: string, goalId: string): Promise<AttemptRow[]> {
	return tx
		.select()
		.from(trialAttempt)
		.where(and(eq(trialAttempt.userId, userId), eq(trialAttempt.goalId, goalId)))
		.orderBy(desc(trialAttempt.startedAt), desc(trialAttempt.id));
}

export async function findAttempt(
	tx: Tx,
	userId: string,
	attemptId: string,
): Promise<AttemptRow | undefined> {
	const [row] = await tx
		.select()
		.from(trialAttempt)
		.where(and(eq(trialAttempt.userId, userId), eq(trialAttempt.id, attemptId)));
	return row;
}

export async function openAttempt(
	tx: Tx,
	userId: string,
	goalId: string,
	milestoneId: string,
): Promise<AttemptRow | undefined> {
	const [row] = await tx
		.select()
		.from(trialAttempt)
		.where(
			and(
				eq(trialAttempt.userId, userId),
				eq(trialAttempt.goalId, goalId),
				eq(trialAttempt.milestoneId, milestoneId),
				inArray(trialAttempt.state, [...OPEN_ATTEMPT_STATES]),
			),
		);
	return row;
}

/** A new attempt; undefined when another open one won the race for the milestone. */
export async function insertAttempt(
	tx: Tx,
	row: typeof trialAttempt.$inferInsert,
): Promise<AttemptRow | undefined> {
	const [inserted] = await tx.insert(trialAttempt).values(row).onConflictDoNothing().returning();
	return inserted;
}

/**
 * Changes an attempt only while it is in one of `from`; undefined when it was not (a job that
 * already ran, a step taken twice).
 */
export async function updateAttempt(
	tx: Tx,
	userId: string,
	attemptId: string,
	from: readonly TrialAttemptState[],
	set: Partial<typeof trialAttempt.$inferInsert>,
): Promise<AttemptRow | undefined> {
	const [row] = await tx
		.update(trialAttempt)
		.set(set)
		.where(
			and(
				eq(trialAttempt.userId, userId),
				eq(trialAttempt.id, attemptId),
				inArray(trialAttempt.state, [...from]),
			),
		)
		.returning();
	return row;
}

export async function deleteAttempt(
	tx: Tx,
	userId: string,
	attemptId: string,
	from: readonly TrialAttemptState[],
): Promise<boolean> {
	const rows = await tx
		.delete(trialAttempt)
		.where(
			and(
				eq(trialAttempt.userId, userId),
				eq(trialAttempt.id, attemptId),
				inArray(trialAttempt.state, [...from]),
			),
		)
		.returning({ id: trialAttempt.id });
	return rows.length > 0;
}

/** How often help was asked for, by milestone. */
export async function helpCounts(
	tx: Tx,
	userId: string,
	goalId: string,
): Promise<Map<string, number>> {
	const rows = await tx
		.select({ milestoneId: milestoneHelp.milestoneId, count: milestoneHelp.count })
		.from(milestoneHelp)
		.where(and(eq(milestoneHelp.userId, userId), eq(milestoneHelp.goalId, goalId)))
		.orderBy(asc(milestoneHelp.milestoneId));
	return new Map(rows.map((r) => [r.milestoneId, r.count]));
}

/** One more time help was asked for on the milestone. */
export async function countHelp(
	tx: Tx,
	userId: string,
	goalId: string,
	milestoneId: string,
): Promise<void> {
	await tx
		.insert(milestoneHelp)
		.values({ userId, goalId, milestoneId, count: 1 })
		.onConflictDoUpdate({
			target: [milestoneHelp.goalId, milestoneHelp.milestoneId],
			set: { count: sql`${milestoneHelp.count} + 1` },
		});
}
