import { asUser, goalsOf } from '@tsundoku/db';
import type { GoalView } from '@tsundoku/contracts';
import type { AppError } from '@tsundoku/lib/errors';
import { ok, type Result } from '@tsundoku/lib/result';
import type { GoalsModuleDeps } from '#src/modules/goals/goals.types.ts';
import { goalViews } from '#src/modules/goals/repository/goals.repository.ts';

/** The user's goals, newest first. */
export function listGoals(
	deps: GoalsModuleDeps,
	userId: string,
	signal: AbortSignal,
): Promise<Result<GoalView[], AppError>> {
	return asUser(
		deps.database,
		{ userId, signal, operation: 'goals.list', logger: deps.logger },
		async (tx) => ok(await goalViews(tx, userId, await goalsOf(tx, userId))),
	);
}
