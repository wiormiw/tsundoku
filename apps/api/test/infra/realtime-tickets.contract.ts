import { expect, test } from 'bun:test';
import type { TicketStore } from '#src/infra/types.ts';

const signal = () => AbortSignal.timeout(5000);

/** The contract every TicketStore keeps; `wait` moves time (real or fake) past a TTL. */
export function ticketStoreContract(
	make: () => TicketStore,
	wait: (ms: number) => Promise<void>,
	id: () => string,
) {
	test('take returns the user once, then undefined', async () => {
		const store = make();
		const ticket = id();
		await store.put(ticket, 'u1', 30, signal());
		expect(await store.take(ticket, signal())).toBe('u1');
		expect(await store.take(ticket, signal())).toBeUndefined();
	});

	test('an unknown ticket is undefined', async () => {
		expect(await make().take(id(), signal())).toBeUndefined();
	});

	test('a TTL of 1 s is gone after 1.1 s', async () => {
		const store = make();
		const ticket = id();
		await store.put(ticket, 'u1', 1, signal());
		await wait(1100);
		expect(await store.take(ticket, signal())).toBeUndefined();
	});

	test('two concurrent takes: exactly one wins', async () => {
		const store = make();
		const ticket = id();
		await store.put(ticket, 'u1', 30, signal());
		const results = await Promise.all([store.take(ticket, signal()), store.take(ticket, signal())]);
		expect(results.filter((r) => r !== undefined)).toEqual(['u1']);
	});
}
