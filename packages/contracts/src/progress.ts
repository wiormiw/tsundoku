import * as v from 'valibot';
import { UNITS } from './curriculum.ts';
import { IsoDate } from './facts.ts';
import { DAY_STATUSES, GoalStateView, RequiredActivity } from './goal-state.ts';
import { Count, Uuid } from './primitives.ts';

/**
 * `GET /goals/:id/state`: the fold's view without its `carry`, which stays in the snapshots (a
 * client never depends on it). Derived from `GoalStateView`, so a field added there reaches both.
 */
export const StateView = v.omit(GoalStateView, ['carry']);
export type StateView = v.InferOutput<typeof StateView>;

/** What one activity asks of the goal's local day, and how much of it is logged. */
export const TodayActivity = v.object({
	...RequiredActivity.entries,
	name: v.string(),
	unit: v.picklist(UNITS),
	/** The sum of the day's `activity.logged` amounts, in the goal's timezone. */
	loggedToday: v.number(),
	/** `loggedToday` has reached `total`. */
	done: v.boolean(),
});
export type TodayActivity = v.InferOutput<typeof TodayActivity>;

/** One running goal's day: its own local date and what is asked of it. */
export const TodayGoal = v.object({
	goalId: Uuid,
	title: v.string(),
	date: IsoDate,
	/** The day is marked offline: nothing is asked of it. */
	offlineToday: v.boolean(),
	activities: v.array(TodayActivity),
});
export type TodayGoal = v.InferOutput<typeof TodayGoal>;

/** `GET /today`: every running goal of the user, each on its own local date. */
export const TodayView = v.object({ goals: v.array(TodayGoal) });
export type TodayView = v.InferOutput<typeof TodayView>;

/** What was logged of one activity over the whole goal. */
export const ActivityTotal = v.object({
	activityId: Uuid,
	name: v.string(),
	unit: v.picklist(UNITS),
	amount: v.number(),
	/** Local days with at least one log. */
	days: Count,
});
export type ActivityTotal = v.InferOutput<typeof ActivityTotal>;

/** `GET /goals/:id/retrospective`: what to judge the goal by; readable while it still runs. */
export const RetrospectiveView = v.object({
	...v.pick(GoalStateView, [
		'phase',
		'endDate',
		'activeDaysUsed',
		'activeDaysTotal',
		'debt',
		'areas',
		'bankruptcies',
	]).entries,
	/** Closed days by how they went. */
	days: v.object(v.entriesFromList(DAY_STATUSES, Count)),
	activities: v.array(ActivityTotal),
});
export type RetrospectiveView = v.InferOutput<typeof RetrospectiveView>;
