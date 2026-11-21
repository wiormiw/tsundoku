import * as v from 'valibot';

export const UNITS = ['reps', 'minutes', 'pages', 'sessions', 'count', 'done'] as const;
export type Unit = (typeof UNITS)[number];

const Uuid = v.pipe(v.string(), v.uuid());
const PositiveInt = v.pipe(v.number(), v.integer(), v.minValue(1));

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
		floor: PositiveInt,
		stretch: PositiveInt,
		cadence: Cadence,
		deliverable: v.optional(v.string()),
	}),
	v.check((a) => a.stretch >= a.floor, 'stretch must be at least the floor'),
);
export type Activity = v.InferOutput<typeof Activity>;

export const Milestone = v.object({
	id: Uuid,
	title: v.pipe(v.string(), v.minLength(1)),
	/** Active days the milestone covers. */
	days: PositiveInt,
	activities: v.pipe(v.array(Activity), v.minLength(1)),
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
