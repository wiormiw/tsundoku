import * as v from 'valibot';
import { DRAFT_STATES } from './planner.ts';
import { Count, Seq, Uuid } from './primitives.ts';
import { ProblemView } from './problem.ts';
import { HELP_STATES, TRIAL_ATTEMPT_STATES } from './trials.ts';

/** `POST /realtime/ticket`: a one-time pass for `GET /ws?ticket=…`, valid for `expiresInS`. */
export const RealtimeTicketView = v.object({ ticket: v.string(), expiresInS: Count });
export type RealtimeTicketView = v.InferOutput<typeof RealtimeTicketView>;

/** `GET /ws`: the ticket, in the query because a browser cannot set headers on an upgrade. */
export const RealtimeQuery = v.object({
	ticket: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
});
export type RealtimeQuery = v.InferOutput<typeof RealtimeQuery>;

/**
 * What a client sends. `hello` says the last seq it has; the answer is a `welcome` that says
 * whether to pull. `ping` is answered with `pong`.
 */
export const ClientMessage = v.variant('type', [
	v.object({ type: v.literal('hello'), v: v.literal(1), data: v.object({ lastSeq: Seq }) }),
	v.object({ type: v.literal('ping'), v: v.literal(1), data: v.optional(v.object({}), {}) }),
]);
export type ClientMessage = v.InferOutput<typeof ClientMessage>;

/**
 * What the server sends: `{ type, v, data }`. `facts.appended` names the user's new last seq, so
 * a device that already has it skips the pull. `state.updated` says a goal's state was computed
 * again (a new fact, or its day ended) and `GET /goals/:id/state` has it ready. `server.restart` comes just before a 1012 close.
 * `draft.updated` says the AI has finished with a plan draft; `trial.updated` that a trial attempt moved on (follow-ups written, graded); `help.updated` that a hint is ready. `resync` says events may have been lost (the server's link to the other instances dropped and
 * came back): the client answers with a `hello`, and pulls if it is behind.
 * The other event types in the design (plan.proposed, reminder, retro.due) arrive with their slices.
 */
export const ServerEvent = v.variant('type', [
	v.object({
		type: v.literal('welcome'),
		v: v.literal(1),
		data: v.object({ lastSeq: Seq, pull: v.boolean() }),
	}),
	v.object({ type: v.literal('pong'), v: v.literal(1), data: v.object({}) }),
	v.object({
		type: v.literal('facts.appended'),
		v: v.literal(1),
		data: v.object({ lastSeq: Seq }),
	}),
	v.object({
		type: v.literal('state.updated'),
		v: v.literal(1),
		data: v.object({ goalId: Uuid, lastSeq: Seq }),
	}),
	v.object({
		type: v.literal('draft.updated'),
		v: v.literal(1),
		data: v.object({ goalId: Uuid, state: v.picklist(DRAFT_STATES) }),
	}),
	v.object({
		type: v.literal('trial.updated'),
		v: v.literal(1),
		data: v.object({ goalId: Uuid, attemptId: Uuid, state: v.picklist(TRIAL_ATTEMPT_STATES) }),
	}),
	v.object({
		type: v.literal('help.updated'),
		v: v.literal(1),
		data: v.object({ requestId: Uuid, state: v.picklist(HELP_STATES) }),
	}),
	v.object({ type: v.literal('server.restart'), v: v.literal(1), data: v.object({}) }),
	v.object({ type: v.literal('resync'), v: v.literal(1), data: v.object({}) }),
	v.object({ type: v.literal('error'), v: v.literal(1), data: ProblemView }),
]);
export type ServerEvent = v.InferOutput<typeof ServerEvent>;

/** The close codes the server uses (RFC 6455 section 7.4.1); clients switch on them. */
export const WS_CLOSE = {
	/** Shutting down: reconnect, to another instance. */
	restart: 1012,
	/** Too many connections for one user: the oldest is closed. */
	policy: 1008,
	/** The server failed handling a frame; reconnect. */
	internal: 1011,
} as const;
