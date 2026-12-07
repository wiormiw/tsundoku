import { untilAborted } from '@tsundoku/lib/abort';
import type { HintStore } from '#src/infra/types.ts';
import { orUnavailable, type Valkey } from '#src/infra/valkey.ts';

const PREFIX = 'help:';

/**
 * Hints in Valkey, never in Postgres: they help for a day and prove nothing. With Valkey down
 * there is nowhere to keep one: 503, and the client asks again.
 */
export function createHintStore(valkey: Pick<Valkey, 'command'>): HintStore {
	const { command } = valkey;
	return {
		async put(key, value, ttlS, signal) {
			const set = command.send('SET', [PREFIX + key, value, 'EX', String(ttlS)]);
			await orUnavailable(untilAborted(set, signal));
		},
		async get(key, signal) {
			const raw: unknown = await orUnavailable(
				untilAborted(command.send('GET', [PREFIX + key]), signal),
			);
			return typeof raw === 'string' ? raw : undefined;
		},
	};
}
