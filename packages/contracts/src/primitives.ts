import * as v from 'valibot';

// Small schemas the contract files share, so each is written once.
export const Uuid = v.pipe(v.string(), v.uuid());
export const PositiveInt = v.pipe(v.number(), v.integer(), v.minValue(1));
export const Count = v.pipe(v.number(), v.integer(), v.minValue(0));
/** A bigint sequence number carried as text, so no client rounds it. */
export const Seq = v.pipe(v.string(), v.regex(/^\d+$/, 'seq is a non-negative integer as text'));
