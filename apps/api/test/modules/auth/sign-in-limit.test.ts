import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { ProblemView } from '@tsundoku/contracts';
import { Lifecycle } from '@tsundoku/lib/lifecycle';
import { silentLogger } from '@tsundoku/lib/log';
import { systemClock } from '@tsundoku/lib/time';
import { createApp } from '#src/bootstrap/app.ts';
import { createAuth } from '#src/infra/auth.ts';
import { createAuthModule } from '#src/modules/auth/auth.module.ts';
import { CLIENT_ADDRESS_HEADER } from '#src/shared/http/client-address.ts';
import { memoryAuthCodes } from '../../support/auth-codes.ts';
import { memoryRateLimit } from '../../support/rate-limit.ts';
import { database, live } from './support.ts';

const maybe = live ? describe : describe.skip;

/** The real router over a real better-auth, with buckets of its own. */
function app() {
	const logger = silentLogger();
	const lifecycle = new Lifecycle(logger);
	lifecycle.markReady();
	const auth = createAuth({
		database,
		env: {
			AUTH_SECRET: 'x'.repeat(32),
			AUTH_BASE_URL: 'http://127.0.0.1:4600',
			SIGNUP_ENABLED: false,
			GOOGLE_CLIENT_ID: undefined,
			GOOGLE_CLIENT_SECRET: undefined,
		},
		mailer: { async send() {} },
		rateLimit: memoryRateLimit(systemClock),
		logger,
		shutdown: lifecycle.signal,
	});
	return createApp({
		logger,
		lifecycle,
		modules: [
			createAuthModule({
				auth,
				database,
				logger,
				authCodes: memoryAuthCodes(systemClock),
				redirectUris: [],
			}),
		],
		authenticate: async () => undefined,
		budgetMs: 10_000,
		debugRoutes: false,
	});
}

const signIn = (api: ReturnType<typeof app>, headers: Record<string, string>) =>
	api.request('/auth/sign-in/email', {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body: JSON.stringify({ email: 'nobody@example.test', password: 'wrong password' }),
	});

maybe('sign-in rate limit', () => {
	test('a new x-forwarded-for per request does not buy a new bucket', async () => {
		const api = app();
		const statuses: number[] = [];
		for (let i = 1; i <= 6; i++) {
			const res = await signIn(api, { 'x-forwarded-for': `198.51.100.${i}` });
			statuses.push(res.status);
			if (res.status === 429) {
				expect(v.parse(ProblemView, await res.json()).code).toBe('common.request.rate_limited');
				expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
			}
		}
		expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
	});

	test('nor does a client sending the trusted header itself', async () => {
		const api = app();
		const statuses: number[] = [];
		for (let i = 1; i <= 6; i++) {
			const res = await signIn(api, { [CLIENT_ADDRESS_HEADER]: `198.51.100.${i}` });
			statuses.push(res.status);
		}
		expect(statuses.at(-1)).toBe(429);
	});
});
