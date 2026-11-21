import * as v from 'valibot';

// Small schemas the contract files share, so each is written once.
export const Uuid = v.pipe(v.string(), v.uuid());
export const PositiveInt = v.pipe(v.number(), v.integer(), v.minValue(1));
export const Count = v.pipe(v.number(), v.integer(), v.minValue(0));
