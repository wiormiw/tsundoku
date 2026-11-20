import * as v from 'valibot';

/** The signed-in user as a client sees them. */
export const UserView = v.object({
	id: v.pipe(v.string(), v.uuid()),
	email: v.pipe(v.string(), v.email()),
	name: v.string(),
	emailVerified: v.boolean(),
});
export type UserView = v.InferOutput<typeof UserView>;

// Built once: the list is large and the check runs on every settings write.
const TIME_ZONES = new Set([...Intl.supportedValuesOf('timeZone'), 'UTC']);

export const TimeZone = v.pipe(
	v.string(),
	v.check((zone) => TIME_ZONES.has(zone), 'must be an IANA time zone'),
);
export type TimeZone = v.InferOutput<typeof TimeZone>;

/** What a user can change about their account. */
export const SettingsView = v.object({
	timezone: TimeZone,
	emailReminders: v.boolean(),
	llmEnabled: v.boolean(),
});
export type SettingsView = v.InferOutput<typeof SettingsView>;

/** `GET /me`: who is signed in and how their account is set. */
export const MeView = v.object({ user: UserView, settings: SettingsView });
export type MeView = v.InferOutput<typeof MeView>;

/** `PATCH /me/settings`: any of the settings, at least one. */
export const UpdateSettingsBody = v.pipe(
	v.strictObject({
		timezone: v.optional(TimeZone),
		emailReminders: v.optional(v.boolean()),
		llmEnabled: v.optional(v.boolean()),
	}),
	v.check((body) => Object.keys(body).length > 0, 'at least one setting is required'),
);
export type UpdateSettingsBody = v.InferOutput<typeof UpdateSettingsBody>;

/** `DELETE /me`: the password proves it is the owner; absent for an account without one. */
export const DeleteAccountBody = v.object({ password: v.optional(v.string()) });
export type DeleteAccountBody = v.InferOutput<typeof DeleteAccountBody>;
