import { isBeforeLocalMidnight } from '@tsundoku/lib/time';
import { isClientFact, type PushedFact } from '@tsundoku/contracts';
import type { GoalsById, Verdict } from '#src/modules/journal/journal.types.ts';

/**
 * The reason a pushed fact is refused, or undefined to accept it. Each rule reads the fact and the
 * goal alone, never another fact of the batch, so the answer does not depend on order.
 */
export function classifyFact(fact: PushedFact, goals: GoalsById): Verdict {
	if (!isClientFact(fact)) return 'type_not_allowed';
	// A device setting belongs to the user, not to a goal.
	if (fact.type === 'settings.changed') return fact.goalId === null ? undefined : 'goal_not_found';
	const goal = fact.goalId === null ? undefined : goals.get(fact.goalId);
	if (goal === undefined) return 'goal_not_found';
	// In retrospective too: a phone that was offline may still bring the last days' logs.
	const open = goal.status === 'running' || goal.status === 'retrospective';
	switch (fact.type) {
		case 'activity.logged':
			if (!open) return 'goal_not_running';
			return goal.activityIds.has(fact.data.activityId) ? undefined : 'activity_not_in_plan';
		case 'debt.rated':
			return goal.areaIds.has(fact.data.areaId) ? undefined : 'area_not_in_goal';
		case 'day.marked_offline':
		case 'day.unmarked_offline': {
			if (!open) return 'goal_not_running';
			// The mark is for a day, and must arrive before that day begins where the goal lives.
			const early = isBeforeLocalMidnight(
				fact.occurredAt,
				Temporal.PlainDate.from(fact.data.date),
				goal.timezone,
			);
			if (early) return undefined;
			return fact.type === 'day.marked_offline' ? 'offline_mark_too_late' : 'unmark_too_late';
		}
	}
}
