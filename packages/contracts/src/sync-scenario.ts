import * as v from 'valibot';
import { Fact, Instant } from './facts.ts';
import { ApprovedPlan, GoalView } from './goals.ts';
import { ClientFact, PushedFact } from './journal.ts';
import { Uuid } from './primitives.ts';
import { GoalState } from './sync.ts';

// A language-neutral fixture format: the Rust and Kotlin clients read the same JSON files, and a
// serde `deny_unknown_fields` reader rejects typos, so every object written here is strict. The
// rows come from the wire schemas (which strip an unknown key rather than reject it), so a row is
// checked to survive its schema unchanged.
//
// Placeholders. A value the server decides (a `receivedAt`, a goal's `createdAt`, a device's
// `lastSeenAt`, an id it makes) cannot be written down, so a fixture holds a placeholder string
// there. `"<instant>"` stands for any ISO instant, `"<uuid>"` for any UUID. Where they may appear:
// a `server` step's response body takes both; a `local` row (in `given` and `expect`) takes
// `"<instant>"` only, and only in `receivedAt` or `createdAt`, and `"<uuid>"` in no row. A client
// compares a response body, and its local state against `expect`, with one rule: objects have the
// same keys, arrays the same length, a literal must be equal, a placeholder accepts any value of
// its kind. To load `given.local` a client replaces each `"<instant>"` with any concrete instant of
// its choosing (the value is never compared with anything that was written down); a client feeding
// a step's body to its sync engine holds whatever instant it was handed, and `expect` is satisfied
// by it.

/** Placeholders and the kind of value each accepts; clients implement the same set. */
export const INSTANT_PLACEHOLDER = '<instant>';
export const UUID_PLACEHOLDER = '<uuid>';

// A server-made field in a local row: only these keys may hold `"<instant>"`.
const SERVER_MADE_KEYS = ['receivedAt', 'createdAt'] as const;
const SAMPLE_INSTANT = '2000-01-01T00:00:00.000Z';

// Structural equality of JSON values, whatever the key order (this package imports only valibot).
const same = (a: unknown, b: unknown): boolean => {
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return a === b;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const left = Object.entries(a);
	return (
		left.length === Object.keys(b).length &&
		left.every(([key, value]) => key in b && same(value, (b as Record<string, unknown>)[key]))
	);
};

const withInstants = (row: unknown): unknown => {
	if (typeof row !== 'object' || row === null || Array.isArray(row)) return row;
	const copy: Record<string, unknown> = { ...row };
	for (const key of SERVER_MADE_KEYS) {
		if (copy[key] === INSTANT_PLACEHOLDER) copy[key] = SAMPLE_INSTANT;
	}
	return copy;
};

// A row of a wire schema in which a server-made field may be a placeholder. The check swaps in a
// sample instant, parses, and requires the parse to change nothing (a typo'd key would be stripped).
const row = <S extends v.GenericSchema>(schema: S) =>
	v.custom<v.InferOutput<S>>((input) => {
		const sample = withInstants(input);
		const parsed = v.safeParse(schema, sample);
		return parsed.success && same(parsed.output, sample);
	}, 'not a row of its wire schema');

/** A plan the client holds, named by its goal. */
export const LocalPlan = v.object({ goalId: Uuid, ...ApprovedPlan.entries });
export type LocalPlan = v.InferOutput<typeof LocalPlan>;

/** What a client holds on disk: the tables it fills from `GET /sync/pull`. */
const local = v.strictObject({
	facts: v.array(row(Fact)),
	goals: v.array(row(GoalView)),
	plans: v.array(row(LocalPlan)),
	states: v.array(row(GoalState)),
});

// What the client's device made and has not yet pushed.
const state = v.strictObject({ local, outbox: v.array(row(ClientFact)) });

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
 * One scenario. `now` fixes the server's clock for the run. Placeholders (see the header) stand
 * for server-decided values: a `server` step's response takes `"<instant>"` and `"<uuid>"`, a
 * `local` row only `"<instant>"` in `receivedAt` or `createdAt`; everything else must match exactly.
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
