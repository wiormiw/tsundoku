import * as v from 'valibot';
import { Fact, Instant } from './facts.ts';
import { PLATFORMS } from './goals.ts';
import { Seq, Uuid } from './primitives.ts';

/** `POST /devices`: the id the device made for itself, what it is and what the user calls it. */
export const RegisterDeviceBody = v.object({
	id: Uuid,
	platform: v.picklist(PLATFORMS),
	name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
});
export type RegisterDeviceBody = v.InferOutput<typeof RegisterDeviceBody>;

export const DeviceView = v.object({
	id: Uuid,
	platform: v.picklist(PLATFORMS),
	name: v.string(),
	lastSeenAt: Instant,
});
export type DeviceView = v.InferOutput<typeof DeviceView>;

// A pushed fact is a `Fact` the server has not yet numbered or stamped.
const unsent = <S extends (typeof Fact.options)[number]>(option: S) =>
	v.omit(option, ['seq', 'receivedAt']);

const [
	goalCreated,
	planApproved,
	revisionApproved,
	activityLogged,
	dayMarkedOffline,
	dayUnmarkedOffline,
	debtRated,
	retroProlonged,
	retroEnded,
	settingsChanged,
	goalRenamed,
] = Fact.options;

/**
 * Any fact a client sends. Server-only types parse too, so one the client should not send is
 * answered `type_not_allowed` for that fact instead of failing the whole push.
 */
export const PushedFact = v.variant('type', [
	unsent(goalCreated),
	unsent(planApproved),
	unsent(revisionApproved),
	unsent(activityLogged),
	unsent(dayMarkedOffline),
	unsent(dayUnmarkedOffline),
	unsent(debtRated),
	unsent(retroProlonged),
	unsent(retroEnded),
	unsent(settingsChanged),
	unsent(goalRenamed),
]);
export type PushedFact = v.InferOutput<typeof PushedFact>;

/** What a client may write: the facts made on a device, and nothing the API alone decides. */
export const CLIENT_FACT_TYPES = [
	'activity.logged',
	'day.marked_offline',
	'day.unmarked_offline',
	'debt.rated',
	'settings.changed',
] as const satisfies readonly PushedFact['type'][];
export type ClientFactType = (typeof CLIENT_FACT_TYPES)[number];

export const ClientFact = v.variant('type', [
	unsent(activityLogged),
	unsent(dayMarkedOffline),
	unsent(dayUnmarkedOffline),
	unsent(debtRated),
	unsent(settingsChanged),
]);
export type ClientFact = v.InferOutput<typeof ClientFact>;

/** Whether a pushed fact is one of the types a client may write. */
export function isClientFact(fact: PushedFact): fact is ClientFact {
	return (CLIENT_FACT_TYPES as readonly string[]).includes(fact.type);
}

/** `POST /facts`: the device and what it made. The ceiling on the count is config (`FACTS_PUSH_MAX`). */
export const PushFactsBody = v.object({
	deviceId: Uuid,
	facts: v.pipe(v.array(PushedFact), v.minLength(1)),
});
export type PushFactsBody = v.InferOutput<typeof PushFactsBody>;

/** Why a fact was refused; clients switch on these, so none is ever renamed. */
export const REJECTION_REASONS = [
	'type_not_allowed',
	'goal_not_found',
	'goal_not_running',
	'activity_not_in_plan',
	'area_not_in_goal',
	'offline_mark_too_late',
	'unmark_too_late',
	'id_taken',
] as const;
export type RejectionReason = (typeof REJECTION_REASONS)[number];

export const FACT_OUTCOMES = ['stored', 'duplicate', 'rejected'] as const;
export type FactOutcome = (typeof FACT_OUTCOMES)[number];

export const PushResultView = v.object({
	results: v.array(
		v.object({
			id: Uuid,
			outcome: v.picklist(FACT_OUTCOMES),
			reason: v.optional(v.picklist(REJECTION_REASONS)),
		}),
	),
	lastSeq: Seq,
});
export type PushResultView = v.InferOutput<typeof PushResultView>;
