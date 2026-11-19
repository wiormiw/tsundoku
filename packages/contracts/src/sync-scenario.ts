import * as v from 'valibot';

// A language-neutral fixture format: the Rust and Kotlin clients read the same JSON files, and a
// serde `deny_unknown_fields` reader rejects typos, so every object here is strict too.
// `local` and `outbox` rows stay unknown until slice B4 types them.
const state = v.strictObject({
	local: v.record(v.string(), v.array(v.unknown())),
	outbox: v.array(v.unknown()),
});

// A bare v.unknown() would let the key go missing; null is the explicit "nothing here".
const present = v.pipe(
	v.unknown(),
	v.check((value) => value !== undefined, 'key is required'),
);

const integer = v.pipe(v.number(), v.integer());

export const SyncScenario = v.strictObject({
	name: v.string(),
	v: v.literal(1),
	given: state,
	steps: v.array(
		v.variant('kind', [
			v.strictObject({
				kind: v.literal('server'),
				request: v.strictObject({ method: v.string(), path: v.string() }),
				response: v.strictObject({ status: integer, body: present }),
			}),
			v.strictObject({ kind: v.literal('event'), event: present }),
			v.strictObject({ kind: v.literal('cancel') }),
		]),
	),
	expect: state,
});
export type SyncScenario = v.InferOutput<typeof SyncScenario>;
