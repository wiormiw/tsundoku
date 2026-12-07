import type { Clock } from '@tsundoku/lib/time';
import type { HintStore } from '#src/infra/types.ts';

/** An in-memory store with the Valkey one's semantics: expiry on read, a put replaces. */
export function memoryHints(clock: Clock): HintStore {
	const entries = new Map<string, { value: string; expiresAtMs: number }>();
	return {
		async put(key, value, ttlS) {
			entries.set(key, { value, expiresAtMs: clock.now().epochMilliseconds + ttlS * 1000 });
		},
		async get(key) {
			const entry = entries.get(key);
			return entry && entry.expiresAtMs > clock.now().epochMilliseconds ? entry.value : undefined;
		},
	};
}
