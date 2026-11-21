import * as v from 'valibot';
import { Fact } from './facts.ts';
import { GoalDetailView } from './goals.ts';
import { Seq, Uuid } from './primitives.ts';
import { StateView } from './progress.ts';

// A seq is a Postgres bigint: past its ceiling the column comparison would fail, not return nothing.
const MAX_SEQ = 2n ** 63n - 1n;

/**
 * `GET /sync/pull`: the client's last seen seq (`"0"` for a first pull) and how many facts it
 * wants. Both arrive as query text. The ceiling on `limit` is config (`SYNC_PULL_PAGE_MAX`); a
 * larger one is served as the ceiling, and none is the ceiling.
 */
export const SyncPullQuery = v.object({
	since: v.optional(
		v.pipe(
			Seq,
			// Valibot runs a check after a failed regex, so a non-number must not reach BigInt.
			v.check(
				(text) => text.length < 19 || (/^\d+$/.test(text) && BigInt(text) <= MAX_SEQ),
				'since is past the largest seq',
			),
		),
		'0',
	),
	limit: v.optional(
		v.pipe(
			v.string(),
			v.regex(/^\d{1,9}$/, 'limit is a positive integer'),
			v.transform(Number),
			v.minValue(1, 'limit is a positive integer'),
		),
	),
});
export type SyncPullQuery = v.InferOutput<typeof SyncPullQuery>;

/** A goal's computed state, named by the goal (a `StateView` does not carry its own id). */
export const GoalState = v.object({ goalId: Uuid, state: StateView });
export type GoalState = v.InferOutput<typeof GoalState>;

/**
 * One page of the user's facts after `since`, ascending by seq. The next pull starts at
 * `nextSince`. The last page (`hasMore: false`) also carries every goal with its current plan and
 * the state of each running or retrospective goal, so a client that has caught up needs no more
 * requests.
 */
export const SyncPullView = v.object({
	facts: v.array(Fact),
	nextSince: Seq,
	hasMore: v.boolean(),
	goals: v.optional(v.array(GoalDetailView)),
	states: v.optional(v.array(GoalState)),
});
export type SyncPullView = v.InferOutput<typeof SyncPullView>;
