import { expect, test } from 'bun:test';
import * as v from 'valibot';
import { StateView } from '@tsundoku/contracts';
import type { StateCache } from '#src/infra/types.ts';

const sample = async (): Promise<StateView> =>
	v.parse(
		StateView,
		await Bun.file(
			new URL('../../../../packages/contracts/samples/StateView.json', import.meta.url),
		).json(),
	);

/**
 * The contract every StateCache keeps; `make(ttlS)` builds one whose entries live about `ttlS`
 * seconds and `wait` moves time (real or fake) forward.
 */
export function stateCacheContract(
	make: (ttlS: number) => StateCache,
	wait: (ms: number) => Promise<void>,
	key: () => string,
) {
	const signal = () => new AbortController().signal;

	test('a miss is undefined', async () => {
		expect(await make(60).get(key(), signal())).toBeUndefined();
	});

	test('a set view reads back equal, under its own key only', async () => {
		const cache = make(60);
		const [a, b] = [key(), key()];
		const view = await sample();
		await cache.set(a, view, signal());
		expect(await cache.get(a, signal())).toEqual(view);
		expect(await cache.get(b, signal())).toBeUndefined();
	});

	test('a set replaces the view under its key', async () => {
		const cache = make(60);
		const k = key();
		const view = await sample();
		await cache.set(k, view, signal());
		await cache.set(k, { ...view, endDate: '2027-01-01' }, signal());
		expect((await cache.get(k, signal()))?.endDate).toBe('2027-01-01');
	});

	test('an entry expires after its ttl, give or take the jitter', async () => {
		const cache = make(1);
		const k = key();
		await cache.set(k, await sample(), signal());
		expect(await cache.get(k, signal())).toBeDefined();
		await wait(1300);
		expect(await cache.get(k, signal())).toBeUndefined();
	});
}
