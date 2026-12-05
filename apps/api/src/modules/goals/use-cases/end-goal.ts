import { setGoalStatus } from '@tsundoku/db';
import type { GoalDetailView } from '@tsundoku/contracts';
import { AlreadyDecided, NotInRetrospective, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { GoalsModuleDeps } from '#src/modules/goals/goals.types.ts';
import { prolongedSince } from '#src/modules/goals/repository/goals.repository.ts';
import { goalNow } from '#src/modules/goals/use-cases/goal-now.ts';
import { writeGoal } from '#src/modules/goals/use-cases/write-goal.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

/** Ends a goal in retrospective, the only way a goal ends; its areas are free at once. */
export async function endGoal(
	deps: GoalsModuleDeps,
	input: GoalLookup,
	signal: AbortSignal,
): Promise<Result<GoalDetailView, AppError>> {
	const { userId, goalId } = input;
	const now = await goalNow(deps, input, signal);
	if (!now.ok) return now;
	if (now.value.state.phase !== 'retrospective') return err(new NotInRetrospective());
	return writeGoal(
		deps,
		now.value,
		'goals.end',
		async (tx) => {
			if (await prolongedSince(tx, userId, goalId, now.value.dayStart)) {
				return err(new AlreadyDecided());
			}
			await setGoalStatus(tx, userId, goalId, 'ended');
			return ok([
				{
					id: Bun.randomUUIDv7(),
					goalId,
					type: 'retro.ended',
					v: 1,
					occurredAt: deps.clock.now().toString({ smallestUnit: 'millisecond' }),
					data: {},
				},
			]);
		},
		signal,
	);
}
