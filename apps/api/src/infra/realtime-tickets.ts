import { untilAborted } from '@tsundoku/lib/abort';
import type { TicketStore } from '#src/infra/types.ts';
import { orUnavailable, type Valkey } from '#src/infra/valkey.ts';

const PREFIX = 'realtime:ticket:';

/**
 * Tickets in Valkey; GETDEL makes a take atomic, so two upgrades with one ticket cannot both win.
 * With Valkey down there is no ticket to give or check: 503, and the client retries.
 */
export function createTicketStore(valkey: Pick<Valkey, 'command'>): TicketStore {
	const { command } = valkey;
	return {
		async put(ticket, userId, ttlS, signal) {
			const set = command.send('SET', [PREFIX + ticket, userId, 'EX', String(ttlS)]);
			await orUnavailable(untilAborted(set, signal));
		},
		async take(ticket, signal) {
			const take = command.send('GETDEL', [PREFIX + ticket]);
			const raw: unknown = await orUnavailable(untilAborted(take, signal));
			return typeof raw === 'string' ? raw : undefined;
		},
	};
}
