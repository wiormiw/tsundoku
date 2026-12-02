import type { Clock } from '@tsundoku/lib/time';
import type { TicketStore } from '#src/infra/types.ts';

/** An in-memory store with the Valkey one's semantics: expiry on read, take removes. */
export function memoryTickets(clock: Clock): TicketStore {
	const entries = new Map<string, { userId: string; expiresAtMs: number }>();
	return {
		async put(ticket, userId, ttlS) {
			entries.set(ticket, { userId, expiresAtMs: clock.now().epochMilliseconds + ttlS * 1000 });
		},
		async take(ticket) {
			const entry = entries.get(ticket);
			entries.delete(ticket);
			return entry && entry.expiresAtMs > clock.now().epochMilliseconds ? entry.userId : undefined;
		},
	};
}
