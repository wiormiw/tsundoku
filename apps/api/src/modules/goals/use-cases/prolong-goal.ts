import { currentPlan } from '@tsundoku/db';
import type { GoalDetailView } from '@tsundoku/contracts';
import { AlreadyDecided, NotInRetrospective, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { GoalsModuleDeps, ProlongGoalInput } from '#src/modules/goals/goals.types.ts';
import { prolongedSince } from '#src/modules/goals/repository/goals.repository.ts';
import { changePlan } from '#src/modules/goals/use-cases/change-plan.ts';
import { goalNow } from '#src/modules/goals/use-cases/goal-now.ts';
import { writeGoal } from '#src/modules/goals/use-cases/write-goal.ts';

/**
 * Gives a goal in retrospective more active days, from tomorrow. The plan has to reach that far:
 * what remains of it may change freely here.
 */
export async function prolongGoal(
	deps: GoalsModuleDeps,
	input: ProlongGoalInput,
	signal: AbortSignal,
): Promise<Result<GoalDetailView, AppError>> {
	const { userId, goalId, body } = input;
	const now = await goalNow(deps, input, signal);
	if (!now.ok) return now;
	const { goal, state, dayStart } = now.value;
	if (state.phase !== 'retrospective') return err(new NotInRetrospective());
	return writeGoal(
		deps,
		now.value,
		'goals.prolong',
		async (tx) => {
			if (await prolongedSince(tx, userId, goalId, dayStart)) return err(new AlreadyDecided());
			const planned = await currentPlan(tx, userId, goalId);
			const revised = await changePlan(deps, tx, {
				goal,
				curriculum: body.curriculum ?? planned!.curriculum,
				reason: 'prolong',
				rangeActiveDays: state.activeDaysTotal + body.extraActiveDays,
				activeDaysUsed: state.activeDaysUsed,
			});
			if (!revised.ok) return revised;
			const prolonged = {
				id: Bun.randomUUIDv7(),
				goalId,
				type: 'retro.prolonged' as const,
				v: 1 as const,
				occurredAt: revised.value.occurredAt,
				data: { extraActiveDays: body.extraActiveDays },
			};
			return ok([prolonged, revised.value]);
		},
		signal,
	);
}
