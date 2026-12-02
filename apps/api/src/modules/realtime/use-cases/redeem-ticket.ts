import { Unauthenticated } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { RealtimeModuleDeps } from '#src/modules/realtime/realtime.types.ts';

/** The user a ticket was issued to, once. Unknown, used or expired is one answer: 401. */
export async function redeemTicket(
	deps: RealtimeModuleDeps,
	ticket: string,
	signal: AbortSignal,
): Promise<Result<string, Unauthenticated>> {
	const userId = await deps.tickets.take(ticket, signal);
	return userId === undefined
		? err(new Unauthenticated('The ticket is unknown or used.'))
		: ok(userId);
}
