import { appendFacts, asUser, currentPlan, goalViews, type NewFact, type Tx } from '@tsundoku/db';
import type { GoalDetailView } from '@tsundoku/contracts';
import { GoalNotFound, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { GoalsModuleDeps } from '#src/modules/goals/goals.types.ts';
import { findGoal } from '#src/modules/goals/repository/goals.repository.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

/**
 * Runs `work` on the locked goal, appends the facts it returns in the same transaction, and
 * answers the goal as it then is; the user's devices hear of the facts once it has committed.
 */
export async function writeGoal(
	deps: GoalsModuleDeps,
	{ userId, goalId }: GoalLookup,
	operation: string,
	work: (tx: Tx) => Promise<Result<NewFact[], AppError>>,
	signal: AbortSignal,
): Promise<Result<GoalDetailView, AppError>> {
	let lastSeq: string | undefined;
	const result = await asUser(
		deps.database,
		{ userId, signal, operation, logger: deps.logger },
		async (tx): Promise<Result<GoalDetailView, AppError>> => {
			if ((await findGoal(tx, userId, goalId, true)) === undefined) return err(new GoalNotFound());
			const facts = await work(tx);
			if (!facts.ok) return facts;
			const appended = await appendFacts(tx, userId, facts.value);
			if (!appended.ok) return err(appended.error);
			lastSeq = appended.value.appended.at(-1)?.seq;
			const row = await findGoal(tx, userId, goalId);
			const [view] = await goalViews(tx, userId, [row!]);
			return ok({ ...view!, plan: (await currentPlan(tx, userId, goalId)) ?? null });
		},
	);
	if (result.ok && lastSeq !== undefined) {
		deps.publish(userId, { type: 'facts.appended', v: 1, data: { lastSeq } });
	}
	return result;
}
