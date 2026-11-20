import { SQL } from 'bun';
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { BunSqlDatabase } from '@tsundoku/db';
import { silentLogger } from '@tsundoku/lib/log';
import { createAuth } from '#src/infra/auth.ts';
import { deleteAccount } from '#src/modules/auth/use-cases/delete-account.ts';
import { appDatabaseUrl, ownerDatabaseUrl } from '../../support/infra.ts';
import { live } from './support.ts';

import { unlimited } from '../../support/rate-limit.ts';

const maybe = live ? describe : describe.skip;

const owner = new SQL({ url: ownerDatabaseUrl, max: 2 });
const emails: string[] = [];
// Ids too: a deleted user's account_deleted row can no longer be found through its email.
const ids: string[] = [];
const password = 'correct horse 1';
const shutdown = new AbortController();

const db = new BunSqlDatabase({
	url: appDatabaseUrl,
	poolMax: 4,
	idleTimeoutS: 5,
	connectTimeoutS: 2,
	closeTimeoutS: 2,
	slowQueryMs: 10_000,
	logger: silentLogger(),
});
const auth = createAuth({
	database: db,
	env: {
		AUTH_SECRET: 'x'.repeat(32),
		AUTH_BASE_URL: 'http://127.0.0.1:4600',
		SIGNUP_ENABLED: true,
		GOOGLE_CLIENT_ID: undefined,
		GOOGLE_CLIENT_SECRET: undefined,
	},
	mailer: { async send() {} },
	rateLimit: unlimited,
	logger: silentLogger(),
	shutdown: shutdown.signal,
});
const deps = { auth, database: db, logger: silentLogger() };

afterEach(async () => {
	const doomed = emails.splice(0);
	const gone = ids.splice(0);
	if (doomed.length === 0) return;
	await owner`delete from audit where user_id = any(${owner.array(gone, 'uuid')})`;
	await owner`delete from "user" where email = any(${owner.array(doomed, 'text')})`;
});
afterAll(async () => {
	await db[Symbol.asyncDispose]();
	await owner.close();
});

/** A verified password account, signed in: its id and a bearer header. */
async function signedIn() {
	const email = `del-${Bun.randomUUIDv7()}@example.test`;
	emails.push(email);
	await auth.api.signUpEmail({ body: { email, password, name: 'T' } });
	await owner`update "user" set email_verified = true where email = ${email}`;
	const id = (await owner`select id from "user" where email = ${email}`)[0]!.id as string;
	ids.push(id);
	const response = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
	const headers = new Headers({
		authorization: `Bearer ${response.headers.get('set-auth-token')}`,
	});
	return { id, email, headers };
}

const exists = async (email: string) =>
	(await owner`select 1 from "user" where email = ${email}`).length === 1;
const signal = () => AbortSignal.timeout(10_000);

maybe('deleteAccount over a real better-auth', () => {
	test('a password account without a password is refused and the user remains', async () => {
		const { id, email, headers } = await signedIn();
		const result = await deleteAccount(deps, { userId: id, headers }, signal());
		expect(!result.ok && result.error.details).toEqual({ reason: 'PASSWORD_REQUIRED' });
		expect(await exists(email)).toBe(true);
	});

	test('the right password deletes the user', async () => {
		const { id, email, headers } = await signedIn();
		const result = await deleteAccount(deps, { userId: id, headers, password }, signal());
		expect(result.ok).toBe(true);
		expect(await exists(email)).toBe(false);
	});

	test('a wrong password is a validation problem and the user remains', async () => {
		const { id, email, headers } = await signedIn();
		const result = await deleteAccount(deps, { userId: id, headers, password: 'nope' }, signal());
		expect(!result.ok && result.error.kind).toBe('validation');
		expect(await exists(email)).toBe(true);
	});
});
