import { asUser, plannedActivities } from '@tsundoku/db';
import { DAY_STATUSES, type RetrospectiveView } from '@tsundoku/contracts';
import { GoalNotFound, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { ProgressModuleDeps } from '#src/modules/progress/progress.types.ts';
import {
	goalTimezone,
	loggedTotals,
} from '#src/modules/progress/repository/progress.repository.ts';
import { getState } from '#src/modules/progress/use-cases/get-state.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

/** How a goal went: its days by kind, its debt and bankruptcies, and what was done in all. */
export async function getRetrospective(
	deps: ProgressModuleDeps,
	input: GoalLookup,
	signal: AbortSignal,
): Promise<Result<RetrospectiveView, AppError>> {
	const { userId, goalId } = input;
	const state = await getState(deps, input, signal);
	if (!state.ok) return state;
	const activities = await asUser(
		deps.database,
		{ userId, signal, operation: 'progress.retrospective', logger: deps.logger },
		async (tx) => {
			const timezone = await goalTimezone(tx, userId, goalId);
			if (timezone === undefined) return err(new GoalNotFound());
			const named = await plannedActivities(tx, userId, goalId);
			const totals = await loggedTotals(tx, userId, goalId, timezone);
			return ok(
				totals.map((total) => {
					const activity = named.get(total.activityId);
					return {
						...total,
						name: activity?.name ?? total.activityId,
						unit: activity?.unit ?? ('count' as const),
					};
				}),
			);
		},
	);
	if (!activities.ok) return activities;
	const days = Object.fromEntries(DAY_STATUSES.map((s) => [s, 0])) as RetrospectiveView['days'];
	for (const day of state.value.days) days[day.status]++;
	return ok({ ...state.value, days, activities: activities.value });
}
