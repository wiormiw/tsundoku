import { describe } from 'bun:test';
import { mutableClock } from '@tsundoku/lib/time';
import { memoryHints } from '../support/hints.ts';
import { hintStoreContract } from './hints.contract.ts';

describe('memory hint store', () => {
	const clock = mutableClock('2026-01-01T00:00:00Z');
	hintStoreContract(
		() => memoryHints(clock),
		async (ms) => clock.advance({ milliseconds: ms }),
		() => Bun.randomUUIDv7(),
	);
});
