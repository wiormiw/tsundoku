import { afterAll, describe } from 'bun:test';
import { createTicketStore } from '#src/infra/realtime-tickets.ts';
import { isValkeyReachable, openValkey } from '../support/infra.ts';
import { ticketStoreContract } from './realtime-tickets.contract.ts';

const live = await isValkeyReachable();
const valkey = openValkey();
if (live) await valkey.start(AbortSignal.timeout(2000));
afterAll(() => valkey[Symbol.asyncDispose]());

describe.skipIf(!live)('valkey ticket store', () => {
	ticketStoreContract(
		() => createTicketStore(valkey),
		(ms) => Bun.sleep(ms),
		() => `test-${Bun.randomUUIDv7()}`,
	);
});
