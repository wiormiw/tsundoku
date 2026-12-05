import { currentPlan, insertPlan, type NewFact, type Tx } from '@tsundoku/db';
import { InvalidCurriculum } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { GoalsModuleDeps, PlanChange } from '#src/modules/goals/goals.types.ts';
import { areaIdsOf } from '#src/modules/goals/repository/goals.repository.ts';

/**
 * Checks a new plan against the one in force and stores it as the next version; returns the fact
 * that puts it in force from tomorrow, for the caller to append. The caller holds the goal's lock.
 */
export async function changePlan(
	deps: GoalsModuleDeps,
	tx: Tx,
	change: PlanChange,
): Promise<Result<NewFact, InvalidCurriculum>> {
	const { goal, curriculum, reason, rangeActiveDays, activeDaysUsed, maxChanged } = change;
	const current = await currentPlan(tx, goal.userId, goal.id);
	if (current === undefined) throw new Error(`goal ${goal.id} is past drafting without a plan`);
	const issues = deps.engine.validateCurriculum(
		curriculum,
		{ areaIds: await areaIdsOf(tx, goal.userId, goal.id), rangeActiveDays },
		{
			current: current.curriculum,
			activeDaysUsed,
			...(maxChanged !== undefined && { maxChanged }),
		},
	);
	if (issues.length > 0) return err(new InvalidCurriculum(undefined, { details: { issues } }));
	const version = current.version + 1;
	const approvedAt = deps.clock.now().toString({ smallestUnit: 'millisecond' });
	await insertPlan(tx, { goalId: goal.id, userId: goal.userId, version, curriculum, approvedAt });
	return ok({
		id: Bun.randomUUIDv7(),
		goalId: goal.id,
		type: 'revision.approved',
		v: 1,
		occurredAt: approvedAt,
		data: { planVersion: version, curriculum, reason },
	});
}
