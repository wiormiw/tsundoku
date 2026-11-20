import * as v from 'valibot';

/** The signed-in user as a client sees them. */
export const UserView = v.object({
	id: v.pipe(v.string(), v.uuid()),
	email: v.pipe(v.string(), v.email()),
	name: v.string(),
	emailVerified: v.boolean(),
});
export type UserView = v.InferOutput<typeof UserView>;
