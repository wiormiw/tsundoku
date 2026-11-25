import { validateCurriculum } from '#src/engine/index.ts';
import {
	appendFacts,
	asUser,
	currentPlan,
	goalViews,
	insertPlan,
	setGoalStatus,
} from '@tsundoku/db';
import type { GoalDetailView } from '@tsundoku/contracts';
import {
	GoalNotDrafting,
	GoalNotFound,
	InvalidCurriculum,
	type AppError,
} from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { ApprovePlanInput, GoalsModuleDeps } from '#src/modules/goals/goals.types.ts';
import { areaIdsOf, findGoal } from '#src/modules/goals/repository/goals.repository.ts';

/**
 * Approves a hand-written curriculum as plan version 1 of a drafting goal and starts it, with its
 * `plan.approved` fact, in one transaction. The goal row is locked so two approvals cannot both
 * find it drafting.
 */
export function approvePlan(
	deps: GoalsModuleDeps,
	input: ApprovePlanInput,
	signal: AbortSignal,
): Promise<Result<GoalDetailView, AppError>> {
	const { userId, goalId, body } = input;
	return asUser(
		deps.database,
		{ userId, signal, operation: 'goals.approve_plan', logger: deps.logger },
		async (tx) => {
			const row = await findGoal(tx, userId, goalId, true);
			if (row === undefined) return err(new GoalNotFound());
			if (row.status !== 'drafting') return err(new GoalNotDrafting());
			const issues = validateCurriculum(body.curriculum, {
				areaIds: await areaIdsOf(tx, userId, goalId),
				rangeActiveDays: row.rangeActiveDays,
			});
			if (issues.length > 0) return err(new InvalidCurriculum(undefined, { details: { issues } }));

			const approvedAt = deps.clock.now().toString({ smallestUnit: 'millisecond' });
			await insertPlan(tx, {
				goalId,
				userId,
				version: 1,
				curriculum: body.curriculum,
				approvedAt,
			});
			const started = await setGoalStatus(tx, userId, goalId, 'running');
			const appended = await appendFacts(tx, userId, [
				{
					id: Bun.randomUUIDv7(),
					goalId,
					type: 'plan.approved',
					v: 1,
					occurredAt: approvedAt,
					data: { planVersion: 1, curriculum: body.curriculum },
				},
			]);
			if (!appended.ok) return err(appended.error);
			const [view] = await goalViews(tx, userId, [started ?? row]);
			return ok({ ...view!, plan: (await currentPlan(tx, userId, goalId)) ?? null });
		},
	);
}
