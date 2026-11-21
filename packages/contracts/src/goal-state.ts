import * as v from 'valibot';
import { Curriculum } from './curriculum.ts';
import { DEBT_RATINGS, IsoDate } from './facts.ts';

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

const Uuid = v.pipe(v.string(), v.uuid());
const Count = v.pipe(v.number(), v.integer(), v.minValue(0));
const Month = v.pipe(v.string(), v.regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'YYYY-MM'));
const Seq = v.pipe(v.string(), v.regex(/^\d+$/));

/** A debt item: owed in the activity's unit until paid, flagged overdue past `dueByK`. */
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
 * What the fold needs to continue after `lastClosedDate`, kept apart from the view so a client never
 * depends on it. Folding from it plus the facts with `seq` above `lastSeq` equals a full fold, as
 * long as none of those facts falls on a day at or before `lastClosedDate`.
 */
export const FoldCarry = v.object({
	// The goal header, from goal.created.
	startDate: IsoDate,
	timezone: v.string(),
	rangeActiveDays: v.pipe(v.number(), v.integer(), v.minValue(1)),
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
	lastSeq: Seq,
});
export type FoldCarry = v.InferOutput<typeof FoldCarry>;

/** The fold's output and a snapshot's `state`; plain JSON (dates are ISO text). */
export const GoalStateView = v.object({
	phase: v.picklist(GOAL_PHASES),
	today: IsoDate,
	endDate: IsoDate,
	activeDaysUsed: Count,
	activeDaysTotal: Count,
	/** One entry per closed day; `k` is the active-day number, null for days that are not active. */
	days: v.array(
		v.object({
			date: IsoDate,
			status: v.picklist(DAY_STATUSES),
			k: v.nullable(Count),
		}),
	),
	/** What today asks of each activity: its floor, the debt it carries in, and the sum. */
	required: v.array(
		v.object({
			activityId: Uuid,
			floor: Count,
			debtDue: v.number(),
			total: v.number(),
		}),
	),
	debt: v.array(
		v.object({ activityId: Uuid, amount: v.pipe(v.number(), v.minValue(0)), overdue: v.boolean() }),
	),
	areas: v.array(
		v.object({ areaId: Uuid, multiplier: v.number(), base: v.number(), replanScale: v.number() }),
	),
	allowance: v.array(v.object({ month: Month, used: Count, cap: Count })),
	bankruptcies: v.array(v.object({ areaId: Uuid, date: IsoDate })),
	lastSeq: Seq,
	carry: FoldCarry,
});
export type GoalStateView = v.InferOutput<typeof GoalStateView>;
