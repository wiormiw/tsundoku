import * as v from 'valibot';

// Small schemas the contract files share, so each is written once.
export const Uuid = v.pipe(v.string(), v.uuid());
export const PositiveInt = v.pipe(v.number(), v.integer(), v.minValue(1));
export const Count = v.pipe(v.number(), v.integer(), v.minValue(0));
/** A bigint sequence number carried as text, so no client rounds it. */
export const Seq = v.pipe(v.string(), v.regex(/^\d+$/, 'seq is a non-negative integer as text'));
/** The largest amount one activity or one log may carry: a wire bound every client shares, far under what a float8 sum overflows. */
export const ACTIVITY_AMOUNT_MAX = 1_000_000_000;
/** A plan's floor or stretch, and nothing a log could exceed. */
export const ActivityAmount = v.pipe(
	v.number(),
	v.integer(),
	v.minValue(1),
	v.maxValue(ACTIVITY_AMOUNT_MAX),
);
