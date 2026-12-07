import { afterAll, expect, test } from 'bun:test';
import { BunSqlDatabase, asUser, insertGoal, trialAttempt, user, type Tx } from '@tsundoku/db';
import { ok } from '@tsundoku/lib/result';
import { withRollback } from '@tsundoku/db/testing';
import { appUrl, isReachable, testOptions } from './support.ts';

const app = new BunSqlDatabase(testOptions({ url: appUrl, poolMax: 2 }));
afterAll(() => app[Symbol.asyncDispose]());

const live = await isReachable();
const migrated =
	live &&
	((await app.sql.unsafe(`SELECT to_regclass('public.trial_attempt') AS t`))[0]?.t as unknown) !=
		null;

const stateOf = (e: unknown): string | undefined => {
	const own = e as { errno?: string; cause?: unknown } | undefined;
	return own?.errno ?? (own?.cause === undefined ? undefined : stateOf(own.cause));
};

const rubric = { task: 'Explain it', evidence: 'text', criteria: ['names the invariant'] };

test.skipIf(!migrated)('a second open attempt for one milestone is refused', () =>
	withRollback(app.db, async (outer) => {
		const userId = Bun.randomUUIDv7();
		await outer.insert(user).values({ id: userId, name: 'u', email: `${userId}@example.test` });
		const signal = new AbortController().signal;
		const run = (work: (tx: Tx) => Promise<unknown>) =>
			asUser(
				{ db: outer, control: app.db },
				{ userId, signal, operation: 'trials.test' },
				async (tx) => ok(await work(tx)),
			);
		const goalId = Bun.randomUUIDv7();
		const milestoneId = Bun.randomUUIDv7();
		await run((tx) =>
			insertGoal(tx, {
				id: goalId,
				userId,
				title: 'learn',
				status: 'running',
				rangeActiveDays: 30,
				startDate: '2026-03-01',
				timezone: 'Asia/Jakarta',
				offlineCapPerMonth: null,
				areas: [],
			}),
		);
		const attempt = (state: 'drafting' | 'passed') => ({
			id: Bun.randomUUIDv7(),
			userId,
			goalId,
			milestoneId,
			state,
			rubric,
			startedAt: new Date(),
		});
		await run((tx) => tx.insert(trialAttempt).values([attempt('passed'), attempt('drafting')]));
		const error = await run((tx) => tx.insert(trialAttempt).values(attempt('drafting'))).then(
			() => undefined,
			(e: unknown) => e,
		);
		expect(stateOf(error)).toBe('23505');
	}),
);
