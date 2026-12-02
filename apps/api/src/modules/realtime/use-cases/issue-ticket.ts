import type { RealtimeTicketView } from '@tsundoku/contracts';
import type { RealtimeModuleDeps } from '#src/modules/realtime/realtime.types.ts';

/**
 * A one-time pass to open a socket. It is random and kept in Valkey under its ttl, not signed: the
 * single use needs Valkey anyway, and then a lookup is all a signature would have saved.
 */
export async function issueTicket(
	deps: RealtimeModuleDeps,
	userId: string,
	signal: AbortSignal,
): Promise<RealtimeTicketView> {
	const ticket = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
	await deps.tickets.put(ticket, userId, deps.ticketTtlS, signal);
	return { ticket, expiresInS: deps.ticketTtlS };
}
