import * as v from 'valibot';
import { TimeZone } from './auth.ts';
import { Curriculum } from './curriculum.ts';
import { DEBT_RATINGS, IsoDate } from './facts.ts';
import { Count, PositiveInt, Seq, Uuid } from './primitives.ts';

export const GOAL_PHASES = ['running', 'retrospective', 'ended'] as const;
export type GoalPhase = (typeof GOAL_PHASES)[number];

export const DAY_STATUSES = [
	'met',
	'short',
	'offline',
	'skipped',
	'missed',
	'retrospective',
] as const;
export type DayStatus = (typeof DAY_STATUSES)[number];

const Month = v.pipe(v.string(), v.regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'YYYY-MM'));

/**
 * A debt item: owed in the activity's unit until paid, flagged overdue past `dueByK`. `FoldCarry.debt`
 * is in creation order, and payment takes the oldest item first.
 */
export const DebtItem = v.object({
	activityId: Uuid,
	areaId: Uuid,
	amount: v.pipe(v.number(), v.minValue(0)),
	/** The active-day number the debt was created on. */
	createdK: Count,
	/** `createdK + dueWindowDays`. */
	dueByK: Count,
});
export type DebtItem = v.InferOutput<typeof DebtItem>;

/** An area's moving parts between days. */
export const AreaCarry = v.object({
	areaId: Uuid,
	multiplier: v.number(),
	base: v.number(),
	/** Product of the bankruptcy replan scales; floors are scaled by it. */
	replanScale: v.number(),
	/** Whether the area's last non-offline closed day created new debt (drives escalation). */
	newDebtYesterday: v.boolean(),
	/** Whether the area paid debt on `lastClosedDate` (a rating for that day needs it). */
	paidDebtOnLastClosed: v.boolean(),
});
export type AreaCarry = v.InferOutput<typeof AreaCarry>;

/**
 * What the fold needs to continue after `lastClosedDate` (S), kept apart from the view so a client
 * never depends on it. `lastSeq` is the highest `seq` among the facts whose local day is at or
 * before S, not the highest seq seen. To resume, take every fact with `occurredAt` at or after the
 * start of day S+1 in `timezone` (whatever its seq), and fold them onto this carry: anything a day
 * at or before S contributes to a later day (marks and ratings for future dates, plans) is already
 * in the carry. A fact with `seq` above `lastSeq` that falls on a day at or before S means this
 * snapshot is stale: the caller picks an earlier one.
 */
export const FoldCarry = v.object({
	/** The rules the state was computed under (`rulesKey`); a snapshot under other rules is stale. */
	rulesKey: v.string(),
	// The goal header, from goal.created.
	startDate: IsoDate,
	timezone: TimeZone,
	rangeActiveDays: PositiveInt,
	/** The goal's own cap on offline plus skipped days per month; null for none. */
	offlinePerMonthCap: v.nullable(Count),
	/** Plans in force, each from the date it applies; the last one at or before a day governs it. */
	plans: v.array(v.object({ effectiveFrom: IsoDate, curriculum: Curriculum })),
	/** Offline marks for days not yet closed: the net state per date (true = marked). */
	pendingMarks: v.array(v.object({ date: IsoDate, marked: v.boolean() })),
	/** Ratings not yet applied (their day is not closed, or the next day has not started). */
	pendingRatings: v.array(
		v.object({ areaId: Uuid, date: IsoDate, rating: v.picklist(DEBT_RATINGS) }),
	),
	debt: v.array(DebtItem),
	areas: v.array(AreaCarry),
	// Counters.
	activeDaysUsed: Count,
	offlineUsed: Count,
	skippedUsed: Count,
	prolongedDays: Count,
	retrospectiveDays: Count,
	/** Offline plus skipped days used, per calendar month. */
	monthUsage: v.array(v.object({ month: Month, used: Count })),
	/** The last day the fold classified; null before the first. */
	lastClosedDate: v.nullable(IsoDate),
	/** Highest `seq` among facts on days at or before `lastClosedDate`; see the resume rule above. */
	lastSeq: Seq,
});
export type FoldCarry = v.InferOutput<typeof FoldCarry>;

/** One closed day; `k` is the active-day number, null for days that are not active. */
export const GoalDay = v.object({
	date: IsoDate,
	status: v.picklist(DAY_STATUSES),
	k: v.nullable(Count),
});
export type GoalDay = v.InferOutput<typeof GoalDay>;

/** What today asks of an activity: its floor, the debt it carries in, and the sum. */
export const RequiredActivity = v.object({
	activityId: Uuid,
	floor: Count,
	debtDue: v.number(),
	total: v.number(),
});
export type RequiredActivity = v.InferOutput<typeof RequiredActivity>;

/** A month's offline plus skipped days used against its cap. */
export const MonthAllowance = v.object({ month: Month, used: Count, cap: Count });
export type MonthAllowance = v.InferOutput<typeof MonthAllowance>;

/** An outstanding debt item as the view lists it. */
export const DebtSummary = v.object({
	...v.pick(DebtItem, ['activityId', 'amount']).entries,
	overdue: v.boolean(),
});
export type DebtSummary = v.InferOutput<typeof DebtSummary>;

/** An area's multiplier, base and replan scale as the view reports them. */
export const AreaSummary = v.pick(AreaCarry, ['areaId', 'multiplier', 'base', 'replanScale']);
export type AreaSummary = v.InferOutput<typeof AreaSummary>;

/** The fold's output and a snapshot's `state`; plain JSON (dates are ISO text). */
export const GoalStateView = v.object({
	phase: v.picklist(GOAL_PHASES),
	today: IsoDate,
	endDate: IsoDate,
	activeDaysUsed: Count,
	activeDaysTotal: Count,
	/** One entry per closed day. */
	days: v.array(GoalDay),
	required: v.array(RequiredActivity),
	/** Today is net-marked offline with allowance room, so nothing is required of it. */
	offlineToday: v.boolean(),
	/** Dates, today or later, whose net offline mark is set (sorted); the open day's pending marks. */
	markedOffline: v.array(IsoDate),
	debt: v.array(DebtSummary),
	areas: v.array(AreaSummary),
	allowance: v.array(MonthAllowance),
	bankruptcies: v.array(v.object({ areaId: Uuid, date: IsoDate })),
	// `lastSeq` and `activeDaysUsed` repeat the carry's: the fold sets both from the same value.
	lastSeq: Seq,
	carry: FoldCarry,
});
export type GoalStateView = v.InferOutput<typeof GoalStateView>;
