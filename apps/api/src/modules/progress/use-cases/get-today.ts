import { asUser, currentPlan } from '@tsundoku/db';
import type { TodayActivity, TodayGoal, TodayView } from '@tsundoku/contracts';
import { localDate } from '#src/engine/index.ts';
import type { AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { ProgressModuleDeps, RunningGoal } from '#src/modules/progress/progress.types.ts';
import {
	loggedBetween,
	runningGoals,
} from '#src/modules/progress/repository/progress.repository.ts';
import { loadState } from '#src/modules/progress/use-cases/load-state.ts';

/** The goal's local day as instants: from its midnight to the next one (a day is 23 to 25 hours at a DST change). */
function dayRange(date: string, timezone: string): { from: Date; to: Date } {
	const start = Temporal.PlainDate.from(date);
	const at = (d: Temporal.PlainDate) => d.toZonedDateTime(timezone).toInstant().epochMilliseconds;
	return { from: new Date(at(start)), to: new Date(at(start.add({ days: 1 }))) };
}

/** One running goal's day: what the state requires, with names from the plan and what is logged. */
async function todayOf(
	deps: ProgressModuleDeps,
	userId: string,
	goal: RunningGoal,
	signal: AbortSignal,
): Promise<Result<TodayGoal, AppError>> {
	const date = localDate(deps.clock.now().toString(), goal.timezone).toString();
	const state = await loadState(deps, { userId, goalId: goal.id, today: date }, signal);
	if (!state.ok) return state;
	if (state.value.required.length === 0) {
		return ok({
			goalId: goal.id,
			title: goal.title,
			date,
			offlineToday: state.value.offlineToday,
			activities: [],
		});
	}
	const { from, to } = dayRange(date, goal.timezone);
	return asUser(
		deps.database,
		{ userId, signal, operation: 'progress.today', logger: deps.logger },
		async (tx) => {
			const plan = await currentPlan(tx, userId, goal.id);
			const logged = await loggedBetween(tx, userId, goal.id, from, to);
			const named = new Map(
				(plan?.curriculum.areas ?? [])
					.flatMap((a) => a.milestones)
					.flatMap((m) => m.activities)
					.map((a) => [a.id, a] as const),
			);
			const activities = state.value.required.map((r): TodayActivity => {
				const loggedToday = logged.get(r.activityId) ?? 0;
				const activity = named.get(r.activityId);
				return {
					...r,
					// A revision that dropped the activity leaves it unnamed, not unlisted.
					name: activity?.name ?? r.activityId,
					unit: activity?.unit ?? 'count',
					loggedToday,
					done: loggedToday >= r.total,
				};
			});
			return ok({
				goalId: goal.id,
				title: goal.title,
				date,
				offlineToday: state.value.offlineToday,
				activities,
			});
		},
	);
}

/** Every running goal of the user with today's asks; each goal's state comes through the cache. */
export async function getToday(
	deps: ProgressModuleDeps,
	userId: string,
	signal: AbortSignal,
): Promise<Result<TodayView, AppError>> {
	const goals = await asUser(
		deps.database,
		{ userId, signal, operation: 'progress.running', logger: deps.logger },
		async (tx) => ok(await runningGoals(tx, userId)),
	);
	const days = await Promise.all(goals.value.map((g) => todayOf(deps, userId, g, signal)));
	const failed = days.find((d) => !d.ok);
	if (failed !== undefined && !failed.ok) return err(failed.error);
	return ok({ goals: days.flatMap((d) => (d.ok ? [d.value] : [])) });
}
