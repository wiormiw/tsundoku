import { asUser } from '@tsundoku/db';
import { GoalNotFound, GoalNotRunning, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { GoalNow, GoalsModuleDeps } from '#src/modules/goals/goals.types.ts';
import { findGoal } from '#src/modules/goals/repository/goals.repository.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

/** The goal with its state as of its local today; one without a plan has none, and is not running. */
export async function goalNow(
	deps: GoalsModuleDeps,
	{ userId, goalId }: GoalLookup,
	signal: AbortSignal,
): Promise<Result<GoalNow, AppError>> {
	const found = await asUser(
		deps.database,
		{ userId, signal, operation: 'goals.now', logger: deps.logger },
		async (tx) => ok(await findGoal(tx, userId, goalId)),
	);
	const goal = found.value;
	if (goal === undefined) return err(new GoalNotFound());
	if (goal.status === 'drafting' || goal.status === 'ended') return err(new GoalNotRunning());
	const day = deps.clock.now().toZonedDateTimeISO(goal.timezone).startOfDay();
	const today = day.toPlainDate().toString();
	const state = await deps.loadState({ userId, goalId, today }, signal);
	if (!state.ok) return state;
	return ok({ goal, state: state.value, dayStart: new Date(day.epochMilliseconds) });
}
