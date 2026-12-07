import { expect, test } from 'bun:test';
import type { HintStore } from '#src/infra/types.ts';

const signal = () => AbortSignal.timeout(5000);

/** The contract every HintStore keeps; `wait` moves time (real or fake) past a TTL. */
export function hintStoreContract(
	make: () => HintStore,
	wait: (ms: number) => Promise<void>,
	id: () => string,
) {
	test('get returns what was put, as often as asked; a second put replaces it', async () => {
		const store = make();
		const key = id();
		await store.put(key, 'one', 30, signal());
		expect(await store.get(key, signal())).toBe('one');
		expect(await store.get(key, signal())).toBe('one');
		await store.put(key, 'two', 30, signal());
		expect(await store.get(key, signal())).toBe('two');
	});

	test('an unknown key is undefined', async () => {
		expect(await make().get(id(), signal())).toBeUndefined();
	});

	test('a TTL of 1 s is gone after 1.1 s', async () => {
		const store = make();
		const key = id();
		await store.put(key, 'x', 1, signal());
		await wait(1100);
		expect(await store.get(key, signal())).toBeUndefined();
	});
}
