import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { claimJobs, enqueueJobs, inTransaction, outbox } from '@tsundoku/db';
import { UnexpectedError } from '@tsundoku/lib/errors';
import { Lifecycle } from '@tsundoku/lib/lifecycle';
import { silentLogger } from '@tsundoku/lib/log';
import { err, ok } from '@tsundoku/lib/result';
import { JobRunner } from '#src/infra/job-runner.ts';
import type { JobHandlers, JobRunnerOptions } from '#src/infra/types.ts';
import { defaults } from '../support/env.ts';
import {
	isMigrated,
	isPostgresReachable,
	isValkeyReachable,
	openDatabase,
	ownerDatabaseUrl,
	valkeyUrl,
} from '../support/infra.ts';

const live =
	(await isValkeyReachable()) &&
	(await isPostgresReachable()) &&
	(await isMigrated(ownerDatabaseUrl));
const database = openDatabase();
afterAll(() => database[Symbol.asyncDispose]());

const runners: JobRunner[] = [];
const keys: string[] = [];
afterEach(async () => {
	for (const runner of runners.splice(0)) await runner[Symbol.asyncDispose]();
	for (const key of keys.splice(0)) await database.db.delete(outbox).where(eq(outbox.key, key));
});

type Recompute = JobHandlers['progress.recompute'];

/** A runner with short waits on its own queue. Rows other tests left are done without a word. */
function startRunner(goalId: string, handler: Recompute, over: Partial<JobRunnerOptions> = {}) {
	const lifecycle = new Lifecycle(silentLogger());
	const runner = new JobRunner({
		database,
		lifecycle,
		logger: silentLogger(),
		url: valkeyUrl,
		connectTimeoutMs: defaults.VALKEY_CONNECT_TIMEOUT_MS,
		prefix: `test-jobs-${Bun.randomUUIDv7()}`,
		concurrency: defaults.JOB_CONCURRENCY,
		attempts: 2,
		backoffMs: 10,
		timeouts: {
			'progress.recompute': 5000,
			'plan.draft': 5000,
			'reminder.send': 5000,
			'trial.followups': 5000,
			'trial.grade': 5000,
			'help.hint': 5000,
		},
		pollMs: 20,
		batch: defaults.OUTBOX_BATCH,
		leaseS: 60,
		maxDispatches: defaults.OUTBOX_MAX_DISPATCHES,
		...over,
	});
	runners.push(runner);
	runner.run({
		'progress.recompute': async (payload, signal) =>
			payload.goalId === goalId ? handler(payload, signal) : ok(undefined),
		'plan.draft': async () => ok(undefined),
		'reminder.send': async () => ok(undefined),
		'trial.followups': async () => ok(undefined),
		'trial.grade': async () => ok(undefined),
		'help.hint': async () => ok(undefined),
	});
	return { runner, lifecycle };
}

const enqueue = (goalId: string, commit = true) => {
	const key = `test:${goalId}`;
	keys.push(key);
	const payload = { userId: Bun.randomUUIDv7(), goalId };
	return inTransaction(database.db, async (tx) => {
		await enqueueJobs(tx, [{ key, type: 'progress.recompute', payload }]);
		return commit ? ok(undefined) : err(new UnexpectedError());
	});
};
const rowOf = async (goalId: string) =>
	(
		await database.db
			.select()
			.from(outbox)
			.where(eq(outbox.key, `test:${goalId}`))
	)[0];
const until = async (done: () => unknown, what: string) => {
	const deadline = Date.now() + 5000;
	while (!(await done())) {
		if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
		await Bun.sleep(10);
	}
};
const gone = async (goalId: string) => (await rowOf(goalId)) === undefined;

describe.skipIf(!live)('JobRunner', () => {
	test('a committed job runs once and its row goes; a rolled-back one never existed', async () => {
		const [goalId, ghost] = [Bun.randomUUIDv7(), Bun.randomUUIDv7()];
		let runs = 0;
		startRunner(goalId, async () => ok(void runs++));
		await enqueue(ghost, false);
		expect(await gone(ghost)).toBe(true);
		await enqueue(goalId);
		await until(() => gone(goalId), 'the row to go');
		expect(runs).toBe(1);
	});

	test('a burst on one key is one job', async () => {
		const goalId = Bun.randomUUIDv7();
		await Promise.all(Array.from({ length: 20 }, () => enqueue(goalId)));
		let runs = 0;
		startRunner(goalId, async () => ok(void runs++));
		await until(() => gone(goalId), 'the row to go');
		expect(runs).toBe(1);
	});

	test('enqueued again while it runs, it runs again', async () => {
		const goalId = Bun.randomUUIDv7();
		let runs = 0;
		startRunner(goalId, async () => {
			if (++runs === 1) await enqueue(goalId);
			return ok(undefined);
		});
		await enqueue(goalId);
		await until(async () => runs === 2 && (await gone(goalId)), 'the second run');
	});

	test('a job that keeps failing is tried JOB_ATTEMPTS times, then kept with the reason', async () => {
		const goalId = Bun.randomUUIDv7();
		let runs = 0;
		startRunner(goalId, async () => {
			runs++;
			return err(new UnexpectedError('no luck'));
		});
		await enqueue(goalId);
		await until(async () => (await rowOf(goalId))?.deadAt, 'the job to be given up on');
		expect(runs).toBe(2);
		expect((await rowOf(goalId))?.error).toContain('no luck');
	});

	test('a job lost with the queue is sent again after its lease', async () => {
		const goalId = Bun.randomUUIDv7();
		await enqueue(goalId);
		// A relay that took the row, and whose queue then vanished.
		await claimJobs(database.db, { limit: 1000, leaseS: 1 });
		let ranAt = 0;
		const began = performance.now();
		startRunner(goalId, async () => ok(void (ranAt = performance.now())));
		await until(() => gone(goalId), 'the resend');
		expect(ranAt - began).toBeGreaterThan(500);
	});

	test('a job sent too often without finishing is given up on, not sent again', async () => {
		const goalId = Bun.randomUUIDv7();
		await enqueue(goalId);
		await database.db
			.update(outbox)
			.set({ dispatches: 3 })
			.where(eq(outbox.key, `test:${goalId}`));
		let runs = 0;
		startRunner(goalId, async () => ok(void runs++), { maxDispatches: 3 });
		await until(async () => (await rowOf(goalId))?.deadAt, 'the job to be given up on');
		expect(runs).toBe(0);
	});

	test('a job cut off by shutdown is not lost and not given up on', async () => {
		const goalId = Bun.randomUUIDv7();
		let started = false;
		const { runner, lifecycle } = startRunner(
			goalId,
			(_payload, signal) =>
				new Promise((_resolve, reject) => {
					started = true;
					signal.addEventListener('abort', () => reject(signal.reason));
				}),
			{ attempts: 1 },
		);
		await enqueue(goalId);
		await until(() => started, 'the job to start');
		lifecycle.abort('SIGTERM');
		await runner.drain(AbortSignal.timeout(3000));
		expect(await rowOf(goalId)).toMatchObject({ deadAt: null, dispatches: 1 });
	});
});

// Stops and starts the compose Valkey, like the outage tests in valkey.integration.test.ts.
describe.skipIf(!live || Bun.env['TSUNDOKU_DOCKER_TESTS'] !== '1')(
	'JobRunner without Valkey',
	() => {
		const container = Bun.env['TSUNDOKU_VALKEY_CONTAINER'] ?? 'tsundoku-valkey-1';
		const docker = async (verb: 'stop' | 'start') => {
			const proc = Bun.spawn(['docker', verb, container], { stdout: 'ignore' });
			expect(await proc.exited).toBe(0);
		};

		test('a job enqueued while it is down waits in the outbox and runs when it is back', async () => {
			const [before, during] = [Bun.randomUUIDv7(), Bun.randomUUIDv7()];
			startRunner(before, async () => ok(undefined));
			await enqueue(before);
			await until(() => gone(before), 'the first job');
			await docker('stop');
			try {
				await enqueue(during);
				await Bun.sleep(1500);
				expect(await rowOf(during)).toMatchObject({ deadAt: null });
			} finally {
				await docker('start');
			}
			const deadline = Date.now() + 20_000;
			while (!(await gone(during)) && Date.now() < deadline) await Bun.sleep(50);
			expect(await gone(during)).toBe(true);
		}, 60_000);
	},
);
