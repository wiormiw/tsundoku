import * as v from 'valibot';
import { asUser, currentPlan, goalsOf } from '@tsundoku/db';
import { Uuid, type Curriculum } from '@tsundoku/contracts';
import { GoalNotFound, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import { aiAllowed } from '#src/modules/trials/repository/trials.repository.ts';
import type {
	GoalTrials,
	PlacedMilestone,
	TrialsModuleDeps,
} from '#src/modules/trials/trials.types.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

/** Every milestone of the plan with the active day it starts on, counted through its area. */
export function placeMilestones(curriculum: Curriculum): PlacedMilestone[] {
	return curriculum.areas.flatMap((area) => {
		let startDay = 0;
		return area.milestones.map((milestone) => {
			const placed = { milestone, startDay };
			startDay += milestone.days;
			return placed;
		});
	});
}

/**
 * The goal, its plan's milestones, how far the fold has come, and whether AI can grade. How far is
 * the fold's answer; reading it changes nothing.
 */
export async function goalTrials(
	deps: TrialsModuleDeps,
	{ userId, goalId }: GoalLookup,
	signal: AbortSignal,
): Promise<Result<GoalTrials, AppError>> {
	if (!v.is(Uuid, goalId)) return err(new GoalNotFound());
	const read = await asUser(
		deps.database,
		{ userId, signal, operation: 'trials.goal', logger: deps.logger },
		async (tx) => {
			const goal = (await goalsOf(tx, userId)).find((g) => g.id === goalId);
			if (goal === undefined) return ok(undefined);
			const plan = await currentPlan(tx, userId, goalId);
			const allowed = deps.llm.enabled && (await aiAllowed(tx, userId));
			return ok({ goal, plan, allowed });
		},
	);
	if (read.value === undefined) return err(new GoalNotFound());
	const { goal, plan, allowed } = read.value;
	const milestones = plan === undefined ? [] : placeMilestones(plan.curriculum);
	let activeDaysUsed = -1;
	if (goal.status === 'ended') activeDaysUsed = Number.MAX_SAFE_INTEGER;
	else if (goal.status !== 'drafting') {
		const today = deps.clock.now().toZonedDateTimeISO(goal.timezone).toPlainDate().toString();
		const state = await deps.loadState({ userId, goalId, today }, signal);
		if (!state.ok) return state;
		activeDaysUsed = state.value.activeDaysUsed;
	}
	return ok({ goal, milestones, activeDaysUsed, aiGrading: allowed ? 'available' : 'off' });
}
