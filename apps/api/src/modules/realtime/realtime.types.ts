import type { Lifecycle } from '@tsundoku/lib/lifecycle';
import type { RealtimeHub } from '#src/infra/realtime-hub.ts';
import type { TicketStore } from '#src/infra/types.ts';
import type { UserDataDeps } from '#src/shared/db/types.ts';

export interface RealtimeModuleDeps extends UserDataDeps {
	tickets: TicketStore;
	hub: Pick<RealtimeHub, 'attach' | 'detach'>;
	/** Cuts a frame's work short on shutdown. */
	lifecycle: Pick<Lifecycle, 'linkedSignal'>;
	/** `REQUEST_TIMEOUT_MS`: one frame's answer gets what one request gets. */
	budgetMs: number;
	/** `REALTIME_TICKET_TTL_S`: how long a ticket waits for its upgrade. */
	ticketTtlS: number;
}

export interface GreetInput {
	userId: string;
	/** The last seq the client has. */
	lastSeq: string;
}
