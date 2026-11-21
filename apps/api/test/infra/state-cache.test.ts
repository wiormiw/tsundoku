import { describe, expect, test } from 'bun:test';
import { mutableClock } from '@tsundoku/lib/time';
import { jitteredTtlMs, stateCacheKey } from '#src/infra/state-cache.ts';
import { memoryStateCache } from '../support/state-cache.ts';
import { stateCacheContract } from './state-cache.contract.ts';

describe('memory state cache', () => {
	const clock = mutableClock('2026-01-01T00:00:00Z');
	stateCacheContract(
		(ttlS) => memoryStateCache(clock, ttlS),
		async (ms) => clock.advance({ milliseconds: ms }),
		() => Bun.randomUUIDv7(),
	);
});

describe('the key and the ttl', () => {
	test('the key names user, goal, last seq and local day', () => {
		expect(stateCacheKey({ userId: 'u', goalId: 'g', lastSeq: '42', today: '2026-03-02' })).toBe(
			'state:u:g:42:2026-03-02',
		);
	});

	test('the ttl is the setting plus or minus 15 %, from the random draw', () => {
		expect(jitteredTtlMs(100, 0.15, () => 0)).toBe(85_000);
		expect(jitteredTtlMs(100, 0.15, () => 0.5)).toBe(100_000);
		expect(jitteredTtlMs(100, 0.15, () => 1)).toBe(115_000);
		expect(jitteredTtlMs(1, 0.15, () => 0)).toBe(850);
		expect(jitteredTtlMs(0.0001, 0.9, () => 0)).toBe(1);
	});
});
