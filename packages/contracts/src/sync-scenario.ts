import * as v from 'valibot';
import { Fact, Instant } from './facts.ts';
import { ApprovedPlan, GoalView } from './goals.ts';
import { ClientFact, PushedFact } from './journal.ts';
import { Uuid } from './primitives.ts';
import { GoalState } from './sync.ts';

// A language-neutral fixture format: the Rust and Kotlin clients read the same JSON files, and a
// serde `deny_unknown_fields` reader rejects typos, so every object written here is strict. The
// rows come from the wire schemas (which strip an unknown key rather than reject it), so a test
// also compares a parsed fixture with its raw text.

/** A plan the client holds, named by its goal. */
export const LocalPlan = v.object({ goalId: Uuid, ...ApprovedPlan.entries });
export type LocalPlan = v.InferOutput<typeof LocalPlan>;

/** What a client holds on disk: the tables it fills from `GET /sync/pull`. */
const local = v.strictObject({
	facts: v.array(Fact),
	goals: v.array(GoalView),
	plans: v.array(LocalPlan),
	states: v.array(GoalState),
});

// What the client's device made and has not yet pushed.
const state = v.strictObject({ local, outbox: v.array(ClientFact) });

// What the server holds before step one, as another device left it. `seq` and `receivedAt` are the
// server's to give, so a seeded fact is the pushed shape; facts are numbered in order from 1.
const seed = v.strictObject({
	goals: v.array(GoalView),
	plans: v.array(LocalPlan),
	facts: v.array(PushedFact),
});

// A bare v.unknown() would let the key go missing; null is the explicit "nothing here".
const present = v.pipe(
	v.unknown(),
	v.check((value) => value !== undefined, 'key is required'),
);

const integer = v.pipe(v.number(), v.integer());

/**
 * One scenario. `now` fixes the server's clock for the run. A `server` step's response may hold
 * the placeholder strings `"<instant>"` (any ISO instant) and `"<uuid>"` (any UUID) where the
 * server decides the value; everything else must match exactly.
 */
export const SyncScenario = v.strictObject({
	name: v.string(),
	v: v.literal(1),
	now: Instant,
	seed,
	given: state,
	steps: v.array(
		v.variant('kind', [
			v.strictObject({
				kind: v.literal('server'),
				request: v.strictObject({
					method: v.string(),
					path: v.string(),
					body: v.optional(present),
				}),
				response: v.strictObject({ status: integer, body: present }),
			}),
			v.strictObject({ kind: v.literal('event'), event: present }),
			v.strictObject({ kind: v.literal('cancel') }),
		]),
	),
	expect: state,
});
export type SyncScenario = v.InferOutput<typeof SyncScenario>;
