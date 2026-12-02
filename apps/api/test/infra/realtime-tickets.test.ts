import { describe } from 'bun:test';
import { mutableClock } from '@tsundoku/lib/time';
import { memoryTickets } from '../support/realtime-tickets.ts';
import { ticketStoreContract } from './realtime-tickets.contract.ts';

describe('memory ticket store', () => {
	const clock = mutableClock('2026-01-01T00:00:00Z');
	ticketStoreContract(
		() => memoryTickets(clock),
		async (ms) => clock.advance({ milliseconds: ms }),
		() => Bun.randomUUIDv7(),
	);
});
