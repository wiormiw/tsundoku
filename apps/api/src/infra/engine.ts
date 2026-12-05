import { dlopen, FFIType, suffix, toArrayBuffer } from 'bun:ffi';
import type { Engine } from '#src/infra/types.ts';

// Every call: (request bytes, their length, meta) -> answer. The engine writes the answer's length
// and a status (0 ok, else the answer is an error message) into meta, and the answer is ours to free.
const CALL = { args: [FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.ptr } as const;
const SYMBOLS = {
	tsundoku_fold: CALL,
	tsundoku_validate_curriculum: CALL,
	tsundoku_rules_key: CALL,
	tsundoku_free: { args: [FFIType.ptr], returns: FFIType.void },
} as const;

type Call = Exclude<keyof typeof SYMBOLS, 'tsundoku_free'>;

/** Where `bun run engine:build` publishes the library: absolute, whatever the working directory. */
export const ENGINE_LIBRARY = new URL(
	`../../../../engine/artifacts/native/libTsundokuEngine.${suffix}`,
	import.meta.url,
).pathname;

/**
 * The engine in `libraryPath`, opened on the first call (a thread that never calls it never loads
 * it). Each thread opens its own handle; the process shares one copy of the library. A failure the
 * engine reports (a request it refuses, a fold that throws) throws here: it is a bug on our side.
 */
export function createEngine(libraryPath: string): Engine {
	let lib: ReturnType<typeof dlopen<typeof SYMBOLS>> | undefined;
	// The calls on one thread run one at a time, so one meta and one codec serve them all.
	const meta = new Int32Array(2);
	const encoder = new TextEncoder();
	const decoder = new TextDecoder();

	function call(name: Call, request: unknown): unknown {
		lib ??= dlopen(libraryPath, SYMBOLS);
		const bytes = encoder.encode(JSON.stringify(request));
		const answer = lib.symbols[name](bytes, bytes.length, meta);
		if (answer === null) throw new Error(`engine ${name}: out of memory`);
		let text: string;
		try {
			text = decoder.decode(toArrayBuffer(answer, 0, meta[0]));
		} finally {
			lib.symbols.tsundoku_free(answer);
		}
		if (meta[1] !== 0) throw new Error(`engine ${name}: ${text}`);
		return JSON.parse(text);
	}

	return {
		fold: (request) => call('tsundoku_fold', request) as ReturnType<Engine['fold']>,
		validateCurriculum: (curriculum, goal, revision) =>
			call('tsundoku_validate_curriculum', { curriculum, goal, revision }) as ReturnType<
				Engine['validateCurriculum']
			>,
		rulesKey: (rules) => call('tsundoku_rules_key', rules) as string,
	};
}
