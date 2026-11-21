import * as v from 'valibot';
import { FACT_TYPES, Instant, IsoDate } from './facts.ts';
import {
	AreaSummary,
	DebtSummary,
	MonthAllowance,
	GoalDay,
	GOAL_PHASES,
	RequiredActivity,
} from './goal-state.ts';
import { Count, Seq, Uuid } from './primitives.ts';

// A day-by-day fixture for the fold, read by the engines' tests and later by the Rust and Kotlin
// clients, so every object is strict. A fact is the Fact envelope without the fields a scenario has
// no use for: `id`, `goalId` and `receivedAt` are filled in when the test expands it into a Fact
// (which then validates `data`), and `seq` defaults to the fact's position, starting at 1.
const ScenarioFact = v.strictObject({
	type: v.picklist(FACT_TYPES),
	occurredAt: Instant,
	seq: v.optional(Seq),
	data: v.unknown(),
});

// An expected entry names its item by one key field and may state any of the others.
const keyed = <K extends string>(view: v.ObjectSchema<v.ObjectEntries, undefined>, key: K) =>
	v.array(
		v.strictObject({
			...v.pick(view, [key] as never).entries,
			...v.partial(v.omit(view, [key] as never)).entries,
		}),
	);

/**
 * What a check asserts: a subset of `GoalStateView`. Fields left out are not checked; `days`,
 * `required` and `allowance` list the entries of interest, found by `date`, `activityId` and
 * `month`; `areas` are found by `areaId`; `requiredExactly`, `debtExactly` (in order) and `daysCount`
 * are exact; `absentDays` lists dates that must have no
 * entry in `days`.
 */
const Expectation = v.strictObject({
	phase: v.optional(v.picklist(GOAL_PHASES)),
	endDate: v.optional(IsoDate),
	activeDaysUsed: v.optional(Count),
	activeDaysTotal: v.optional(Count),
	days: v.optional(keyed(GoalDay, 'date')),
	absentDays: v.optional(v.array(IsoDate)),
	required: v.optional(keyed(RequiredActivity, 'activityId')),
	/** `required` as the whole list (order aside): `[]` asserts nothing is required. */
	requiredExactly: v.optional(keyed(RequiredActivity, 'activityId')),
	areas: v.optional(keyed(AreaSummary, 'areaId')),
	/** The whole outstanding debt list, oldest item first: `[]` asserts there is none. */
	debtExactly: v.optional(v.array(v.partial(DebtSummary))),
	/** The bankruptcies recorded so far, in order. */
	bankruptcies: v.optional(v.array(v.strictObject({ areaId: Uuid, date: IsoDate }))),
	/** How many closed days `days` holds. */
	daysCount: v.optional(Count),
	allowance: v.optional(keyed(MonthAllowance, 'month')),
	/** The dates, today or later, marked offline in the open-day view (`[]` asserts none). */
	offlineToday: v.optional(v.boolean()),
	markedOffline: v.optional(v.array(IsoDate)),
});
export type Expectation = v.InferOutput<typeof Expectation>;

export const FoldScenario = v.strictObject({
	name: v.pipe(v.string(), v.minLength(1)),
	/** Overrides of the default rules, by rule name. */
	rules: v.optional(v.record(v.string(), v.number())),
	facts: v.array(ScenarioFact),
	checks: v.pipe(v.array(v.strictObject({ today: IsoDate, expect: Expectation })), v.minLength(1)),
});
export type FoldScenario = v.InferOutput<typeof FoldScenario>;
