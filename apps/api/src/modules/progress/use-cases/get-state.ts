import { localDate } from '#src/engine/index.ts';
import { asUser } from '@tsundoku/db';
import type { StateView } from '@tsundoku/contracts';
import { GoalNotFound, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { ProgressModuleDeps } from '#src/modules/progress/progress.types.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';
import { goalTimezone } from '#src/modules/progress/repository/progress.repository.ts';
import { loadState } from '#src/modules/progress/use-cases/load-state.ts';

/** One goal's state as of today in the goal's own timezone; another user's goal is not found. */
export async function getState(
	deps: ProgressModuleDeps,
	input: GoalLookup,
	signal: AbortSignal,
): Promise<Result<StateView, AppError>> {
	const { userId, goalId } = input;
	const timezone = await asUser(
		deps.database,
		{ userId, signal, operation: 'progress.timezone', logger: deps.logger },
		async (tx) => ok(await goalTimezone(tx, userId, goalId)),
	);
	if (timezone.value === undefined) return err(new GoalNotFound());
	const today = localDate(deps.clock.now().toString(), timezone.value).toString();
	return loadState(deps, { userId, goalId, today }, signal);
}
