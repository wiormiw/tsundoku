import { afterAll, describe } from 'bun:test';
import { createHintStore } from '#src/infra/hints.ts';
import { isValkeyReachable, openValkey } from '../support/infra.ts';
import { hintStoreContract } from './hints.contract.ts';

const live = await isValkeyReachable();
const valkey = openValkey();
if (live) await valkey.start(AbortSignal.timeout(2000));
afterAll(() => valkey[Symbol.asyncDispose]());

describe.skipIf(!live)('valkey hint store', () => {
	hintStoreContract(
		() => createHintStore(valkey),
		(ms) => Bun.sleep(ms),
		() => `test-${Bun.randomUUIDv7()}`,
	);
});
