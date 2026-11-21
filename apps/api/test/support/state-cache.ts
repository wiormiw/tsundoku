import type { StateView } from '@tsundoku/contracts';
import type { Clock } from '@tsundoku/lib/time';
import type { StateCache } from '#src/infra/types.ts';

/** An in-memory state cache with the same expiry, on an injectable clock. */
export function memoryStateCache(clock: Clock, ttlS: number): StateCache & { size: number } {
	const entries = new Map<string, { view: StateView; expires: number }>();
	return {
		get size() {
			return entries.size;
		},
		async get(key) {
			const held = entries.get(key);
			if (held === undefined || held.expires <= clock.now().epochMilliseconds) return undefined;
			return structuredClone(held.view);
		},
		async set(key, view) {
			entries.set(key, {
				view: structuredClone(view),
				expires: clock.now().epochMilliseconds + ttlS * 1000,
			});
		},
	};
}
