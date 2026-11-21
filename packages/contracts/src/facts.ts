import * as v from 'valibot';
import { TimeZone } from './auth.ts';
import { Curriculum } from './curriculum.ts';

export const FACT_TYPES = [
	'goal.created',
	'plan.approved',
	'revision.approved',
	'activity.logged',
	'day.marked_offline',
	'day.unmarked_offline',
	'debt.rated',
	'retro.prolonged',
	'retro.ended',
	'settings.changed',
] as const;
export type FactType = (typeof FACT_TYPES)[number];

export const REVISION_REASONS = ['requested', 'bankruptcy', 'prolong'] as const;
export type RevisionReason = (typeof REVISION_REASONS)[number];

export const DEBT_RATINGS = ['easy', 'right', 'hard'] as const;
export type DebtRating = (typeof DEBT_RATINGS)[number];

const Uuid = v.pipe(v.string(), v.uuid());
export const IsoDate = v.pipe(v.string(), v.isoDate());
export type IsoDate = v.InferOutput<typeof IsoDate>;
const Instant = v.pipe(v.string(), v.isoTimestamp());
const PositiveInt = v.pipe(v.number(), v.integer(), v.minValue(1));

// One envelope, one `data` shape per type. `seq` is a bigint carried as text, so no client rounds it.
const fact = <T extends FactType, D extends v.GenericSchema>(type: T, data: D) =>
	v.object({
		id: Uuid,
		goalId: v.nullable(Uuid),
		seq: v.pipe(v.string(), v.regex(/^\d+$/, 'seq is a non-negative integer as text')),
		type: v.literal(type),
		v: v.literal(1),
		occurredAt: Instant,
		receivedAt: Instant,
		data,
	});

export const Fact = v.variant('type', [
	fact(
		'goal.created',
		v.object({
			title: v.pipe(v.string(), v.minLength(1)),
			areas: v.array(v.object({ id: Uuid, name: v.pipe(v.string(), v.minLength(1)) })),
			rangeActiveDays: PositiveInt,
			startDate: IsoDate,
			timezone: TimeZone,
			caps: v.object({
				offlinePerMonth: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
			}),
		}),
	),
	fact('plan.approved', v.object({ planVersion: v.literal(1), curriculum: Curriculum })),
	fact(
		'revision.approved',
		v.object({
			planVersion: PositiveInt,
			curriculum: Curriculum,
			reason: v.picklist(REVISION_REASONS),
		}),
	),
	fact(
		'activity.logged',
		v.object({
			activityId: Uuid,
			amount: v.pipe(v.number(), v.minValue(0)),
			note: v.optional(v.string()),
		}),
	),
	fact('day.marked_offline', v.object({ date: IsoDate })),
	fact('day.unmarked_offline', v.object({ date: IsoDate })),
	fact('debt.rated', v.object({ areaId: Uuid, date: IsoDate, rating: v.picklist(DEBT_RATINGS) })),
	fact('retro.prolonged', v.object({ extraActiveDays: PositiveInt })),
	fact('retro.ended', v.object({})),
	fact('settings.changed', v.object({ timezone: v.optional(TimeZone) })),
]);
export type Fact = v.InferOutput<typeof Fact>;
