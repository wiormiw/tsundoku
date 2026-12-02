import { expect, test } from 'bun:test';
import { ServiceUnavailable } from '@tsundoku/lib/errors';
import { orUnavailable } from '#src/infra/valkey.ts';

test('a Valkey that is down is a 503; any other failure passes through unchanged', async () => {
	const down = Object.assign(new Error('Connection has failed'), {
		code: 'ERR_REDIS_CONNECTION_CLOSED',
	});
	const refused = orUnavailable(Promise.reject(down));
	expect(refused).rejects.toBeInstanceOf(ServiceUnavailable);
	expect(await refused.catch((e: ServiceUnavailable) => e.cause)).toBe(down);

	const other = new Error('WRONGTYPE');
	expect(orUnavailable(Promise.reject(other))).rejects.toBe(other);
	expect(await orUnavailable(Promise.resolve('OK'))).toBe('OK');
});
