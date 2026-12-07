import * as v from 'valibot';
import { ActivityAmount, PositiveInt, Uuid } from './primitives.ts';

export const UNITS = ['reps', 'minutes', 'pages', 'sessions', 'count', 'done'] as const;
export type Unit = (typeof UNITS)[number];

/** ISO weekday numbers, 1 = Monday .. 7 = Sunday. */
export const Weekday = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(7));

export const Cadence = v.variant('kind', [
	v.object({ kind: v.literal('daily') }),
	v.object({
		kind: v.literal('weekly'),
		weekdays: v.pipe(
			v.array(Weekday),
			v.minLength(1),
			v.check((days) => new Set(days).size === days.length, 'weekdays must be unique'),
		),
	}),
]);
export type Cadence = v.InferOutput<typeof Cadence>;

export const Activity = v.pipe(
	v.object({
		id: Uuid,
		name: v.pipe(v.string(), v.minLength(1)),
		unit: v.picklist(UNITS),
		floor: ActivityAmount,
		stretch: ActivityAmount,
		cadence: Cadence,
		deliverable: v.optional(v.string()),
	}),
	v.check((a) => a.stretch >= a.floor, 'stretch must be at least the floor'),
);
export type Activity = v.InferOutput<typeof Activity>;

/** What a trial's practice part takes: pasted code, typed figures, or a worked answer in prose. */
export const TRIAL_EVIDENCE = ['code', 'figures', 'text'] as const;
export type TrialEvidenceKind = (typeof TRIAL_EVIDENCE)[number];

/** Every rubric starts with these, the same everywhere; a trial adds its own one to three. */
export const FIXED_CRITERIA = ['correct', 'complete', 'limits', 'follow-ups'] as const;
export type FixedCriterion = (typeof FIXED_CRITERIA)[number];

const Filled = v.pipe(v.string(), v.trim(), v.minLength(1));

/** What proves a milestone, planned with it so the bar is known from day one. */
export const Trial = v.object({
	task: Filled,
	evidence: v.picklist(TRIAL_EVIDENCE),
	criteria: v.pipe(v.array(Filled), v.minLength(1), v.maxLength(3)),
	timeLimitMin: v.optional(PositiveInt),
});
export type Trial = v.InferOutput<typeof Trial>;

export const Milestone = v.object({
	id: Uuid,
	title: v.pipe(v.string(), v.minLength(1)),
	/** Active days the milestone covers. */
	days: PositiveInt,
	activities: v.pipe(v.array(Activity), v.minLength(1)),
	trial: v.optional(Trial),
});
export type Milestone = v.InferOutput<typeof Milestone>;

export const Area = v.object({
	id: Uuid,
	name: v.pipe(v.string(), v.minLength(1)),
	milestones: v.array(Milestone),
});
export type Area = v.InferOutput<typeof Area>;

/** A goal's plan: one to three areas, each a run of milestones. */
export const Curriculum = v.object({
	areas: v.pipe(v.array(Area), v.minLength(1), v.maxLength(3)),
});
export type Curriculum = v.InferOutput<typeof Curriculum>;
