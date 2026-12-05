import type { GoalDetailView } from '@tsundoku/contracts';
import { GoalNotRunning, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { GoalsModuleDeps, RevisePlanInput } from '#src/modules/goals/goals.types.ts';
import { changePlan } from '#src/modules/goals/use-cases/change-plan.ts';
import { goalNow } from '#src/modules/goals/use-cases/goal-now.ts';
import { writeGoal } from '#src/modules/goals/use-cases/write-goal.ts';

/** Changes a running goal's plan from tomorrow on, within the limit on how much may change. */
export async function revisePlan(
	deps: GoalsModuleDeps,
	input: RevisePlanInput,
	signal: AbortSignal,
): Promise<Result<GoalDetailView, AppError>> {
	const now = await goalNow(deps, input, signal);
	if (!now.ok) return now;
	const { goal, state } = now.value;
	if (state.phase !== 'running') return err(new GoalNotRunning());
	return writeGoal(
		deps,
		now.value,
		'goals.revise_plan',
		async (tx) => {
			const revised = await changePlan(deps, tx, {
				goal,
				curriculum: input.body.curriculum,
				reason: 'requested',
				rangeActiveDays: state.activeDaysTotal,
				activeDaysUsed: state.activeDaysUsed,
				maxChanged: deps.revisionMaxRatio,
			});
			return revised.ok ? ok([revised.value]) : revised;
		},
		signal,
	);
}
