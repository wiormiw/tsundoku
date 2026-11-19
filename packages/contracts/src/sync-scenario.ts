import * as v from 'valibot';

// A language-neutral fixture format: the Rust and Kotlin clients read the same JSON files.
// `local` and `outbox` rows stay unknown until slice B4 types them.
const state = v.object({
	local: v.record(v.string(), v.array(v.unknown())),
	outbox: v.array(v.unknown()),
});

export const SyncScenario = v.object({
	name: v.string(),
	v: v.literal(1),
	given: state,
	steps: v.array(
		v.variant('kind', [
			v.object({
				kind: v.literal('server'),
				request: v.object({ method: v.string(), path: v.string() }),
				response: v.object({ status: v.number(), body: v.unknown() }),
			}),
			v.object({ kind: v.literal('event'), event: v.unknown() }),
			v.object({ kind: v.literal('cancel') }),
		]),
	),
	expect: state,
});
