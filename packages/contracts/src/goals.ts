import * as v from 'valibot';
import { TimeZone } from './auth.ts';
import { Curriculum } from './curriculum.ts';
import { Instant, IsoDate } from './facts.ts';
import { Count, PositiveInt, Uuid } from './primitives.ts';

/** A goal's lifecycle: only a retrospective decision ends it. */
export const GOAL_STATUSES = ['drafting', 'running', 'retrospective', 'ended'] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export const PLATFORMS = ['desktop', 'android', 'other'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const GOAL_RANGE_ACTIVE_DAYS = { min: 7, max: 365 } as const;
export const MAX_GOAL_AREAS = 3;

const GoalTitle = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200));

/** `POST /goals`: the combination (1 to 3 areas) and the range it runs over. */
export const CreateGoalBody = v.object({
	title: GoalTitle,
	areas: v.pipe(
		v.array(v.object({ name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)) })),
		v.minLength(1),
		v.maxLength(MAX_GOAL_AREAS),
	),
	rangeActiveDays: v.pipe(
		v.number(),
		v.integer(),
		v.minValue(GOAL_RANGE_ACTIVE_DAYS.min),
		v.maxValue(GOAL_RANGE_ACTIVE_DAYS.max),
	),
	startDate: IsoDate,
	offlineCapPerMonth: v.optional(Count),
});
export type CreateGoalBody = v.InferOutput<typeof CreateGoalBody>;

export const GoalArea = v.object({ id: Uuid, name: v.string() });
export type GoalArea = v.InferOutput<typeof GoalArea>;

/** A goal as a client lists it; `timezone` is the one snapshotted at creation. */
export const GoalView = v.object({
	id: Uuid,
	title: v.string(),
	status: v.picklist(GOAL_STATUSES),
	rangeActiveDays: PositiveInt,
	startDate: IsoDate,
	timezone: TimeZone,
	offlineCapPerMonth: v.nullable(Count),
	areas: v.array(GoalArea),
	createdAt: Instant,
});
export type GoalView = v.InferOutput<typeof GoalView>;

/** The plan in force: its version, the curriculum and when it was approved. */
export const ApprovedPlan = v.object({
	version: PositiveInt,
	curriculum: Curriculum,
	approvedAt: Instant,
});
export type ApprovedPlan = v.InferOutput<typeof ApprovedPlan>;

/** `GET /goals/:id` and the answer to approving a plan: the goal with its current plan, if any. */
export const GoalDetailView = v.object({ ...GoalView.entries, plan: v.nullable(ApprovedPlan) });
export type GoalDetailView = v.InferOutput<typeof GoalDetailView>;

/** `POST /goals/:id/plan`: a hand-written curriculum, approved as plan version 1. */
export const ApprovePlanBody = v.object({ curriculum: Curriculum });
export type ApprovePlanBody = v.InferOutput<typeof ApprovePlanBody>;

/** `POST /goals/:id/rename`: a new title, in any status; the plan and the log's meaning stay. */
export const RenameGoalBody = v.object({ title: GoalTitle });
export type RenameGoalBody = v.InferOutput<typeof RenameGoalBody>;

/** `POST /goals/:id/revision`: the plan from tomorrow on; only part of what remains may change. */
export const RevisePlanBody = v.object({ curriculum: Curriculum });
export type RevisePlanBody = v.InferOutput<typeof RevisePlanBody>;

/**
 * `POST /goals/:id/prolong`: more active days for a goal in retrospective. The plan has to cover
 * them, so a curriculum is needed unless the present one already reaches that far.
 */
export const ProlongGoalBody = v.object({
	extraActiveDays: v.pipe(PositiveInt, v.maxValue(GOAL_RANGE_ACTIVE_DAYS.max)),
	curriculum: v.optional(Curriculum),
});
export type ProlongGoalBody = v.InferOutput<typeof ProlongGoalBody>;
