import { asUser, currentPlan, goalViews } from '@tsundoku/db';
import type { GoalDetailView } from '@tsundoku/contracts';
import { GoalNotFound, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { GoalsModuleDeps } from '#src/modules/goals/goals.types.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';
import { findGoal } from '#src/modules/goals/repository/goals.repository.ts';

/** One goal with its current plan; another user's goal is not found. */
export function getGoal(
	deps: GoalsModuleDeps,
	input: GoalLookup,
	signal: AbortSignal,
): Promise<Result<GoalDetailView, AppError>> {
	const { userId, goalId } = input;
	return asUser(
		deps.database,
		{ userId, signal, operation: 'goals.get', logger: deps.logger },
		async (tx) => {
			const row = await findGoal(tx, userId, goalId);
			if (row === undefined) return err(new GoalNotFound());
			const [view] = await goalViews(tx, userId, [row]);
			const plan = (await currentPlan(tx, userId, goalId)) ?? null;
			return ok({ ...view!, plan });
		},
	);
}
