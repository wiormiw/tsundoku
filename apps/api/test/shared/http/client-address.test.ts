import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { CLIENT_ADDRESS_HEADER, withClientAddress } from '#src/shared/http/client-address.ts';
import type { AppEnv } from '#src/shared/http/types.ts';

const seen = async (trustProxy: boolean, forwarded: string) => {
	const app = new Hono<AppEnv>().get('/', (c) =>
		c.text(withClientAddress(c, trustProxy).headers.get(CLIENT_ADDRESS_HEADER) ?? 'none'),
	);
	const headers = { 'x-forwarded-for': forwarded, [CLIENT_ADDRESS_HEADER]: '203.0.113.9' };
	return (await app.request('/', { headers })).text();
};

test('behind our proxy the last forwarded address counts, not the ones a client makes up', async () => {
	expect(await seen(true, '1.1.1.1, 198.51.100.7')).toBe('198.51.100.7');
	expect(await seen(false, '1.1.1.1, 198.51.100.7')).toBe('none');
});
