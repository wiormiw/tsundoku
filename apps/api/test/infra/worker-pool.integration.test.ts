import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { rm } from 'node:fs/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { loadGoalFacts, asUser } from '@tsundoku/db';
import { engine } from '../support/engine.ts';
import {
	GoalNotFound,
	PoolSaturated,
	RequestTimeout,
	ServiceUnavailable,
	WorkerFailed,
} from '@tsundoku/lib/errors';
import { httpStatusByKind } from '@tsundoku/lib/problem';
import { captureLogger, recordSpans } from '@tsundoku/lib/testing';
import { WorkerHandle } from '#src/infra/worker-handle.ts';
import { WorkerPool } from '#src/infra/worker-pool.ts';
import type { FoldTask } from '#src/infra/types.ts';
import { hangFlag } from '../support/workers/flaky-flag.ts';
import { poolOptions, seedGoals, type SeededGoal } from '../support/fold-world.ts';
import {
	isMigrated,
	isPostgresReachable,
	openDatabase,
	ownerDatabaseUrl,
} from '../support/infra.ts';
import { recordMetrics } from '../support/metrics.ts';

const live = (await isPostgresReachable()) && (await isMigrated(ownerDatabaseUrl));
const owner = openDatabase(ownerDatabaseUrl, 2);
const app = openDatabase();
const meters = recordMetrics();
const spans = recordSpans();
const never = new AbortController().signal;
const TODAY = '2026-03-06';

let goals: SeededGoal[] = [];
let cleanup = async () => {};
const pools: WorkerPool[] = [];

const startPool = async (overrides: Parameters<typeof poolOptions>[1] = {}) => {
	const pool = new WorkerPool(poolOptions(app.control, overrides));
	pools.push(pool);
	await pool.start(AbortSignal.timeout(10_000));
	return pool;
};
const taskFor = (goal: SeededGoal, today = TODAY): FoldTask => ({ ...goal, today });

/** The fold done inline on the facts the database holds: what the pool's answer must equal. */
async function inline(goal: SeededGoal, today = TODAY) {
	const result = await asUser(
		app,
		{ userId: goal.userId, signal: never, operation: 'test' },
		async (tx) => ({ ok: true as const, value: await loadGoalFacts(tx, goal.userId, goal.goalId) }),
	);
	if (!result.ok) throw new Error('unreachable');
	return engine.fold({ facts: result.value, today, rules: {}, keepClosed: 0 }).state;
}

/** Holds an exclusive lock on `fact` so a worker's load blocks, until `release()`. */
async function lockFacts() {
	let release!: () => void;
	const held = new Promise<void>((resolve) => (release = resolve));
	let locked!: () => void;
	const lockedNow = new Promise<void>((resolve) => (locked = resolve));
	const transaction = owner.sql.begin(async (tx) => {
		await tx`lock table fact in access exclusive mode`;
		locked();
		await held;
	});
	await lockedNow;
	return { release: () => (release(), transaction) };
}

const backends = async (appName: string) =>
	(await owner.sql`select pid, state, wait_event_type from pg_stat_activity where application_name = ${appName}`) as Array<{
		pid: number;
		state: string;
		wait_event_type: string | null;
	}>;

async function until(check: () => Promise<boolean>, ms: number): Promise<number | undefined> {
	const t0 = performance.now();
	while (performance.now() - t0 < ms) {
		if (await check()) return performance.now() - t0;
		await Bun.sleep(10);
	}
	return undefined;
}

beforeAll(async () => {
	if (!live) return;
	const seeded = await seedGoals(owner, app, 20);
	goals = seeded.goals;
	cleanup = seeded.cleanup;
});
afterEach(async () => {
	for (const pool of pools.splice(0)) await pool[Symbol.asyncDispose]();
});
afterAll(async () => {
	await cleanup();
	await app[Symbol.asyncDispose]();
	await owner[Symbol.asyncDispose]();
});

describe.skipIf(!live)('WorkerPool', () => {
	test('start waits for every worker, which name their backends; dispose frees them', async () => {
		const pool = await startPool({ size: 3 });
		expect(await pool.check()).toMatchObject({ ok: true, detail: '3/3 workers alive' });
		// Warm the connection: a worker's pool is lazy beyond the start ping.
		await pool.run(taskFor(goals[0]!), never);
		const [first] = await backends('tsundoku-worker-0');
		expect(first).toBeDefined();
		await pool[Symbol.asyncDispose]();
		const gone = await until(async () => (await backends('tsundoku-worker-0')).length === 0, 3000);
		console.log('workers dispose: backends gone after (ms)', gone);
		expect(gone).toBeDefined();
	});

	test('a fold through the pool answers what the engine gives inline, and writes snapshots', async () => {
		const pool = await startPool();
		spans.reset();
		const goal = goals[1]!;
		const result = await pool.run(taskFor(goal), never);
		if (!result.ok) throw result.error;
		const expected = await inline(goal);
		const { carry: _carry, ...view } = expected;
		expect(result.value).toEqual({ ...view, closedDays: expected.days.length });
		expect(result.value.closedDays).toBeGreaterThan(0);

		const span = spans.spans().find((s) => s.name === 'fold');
		expect(span?.attributes['tsundoku.fold.facts']).toBe(4);
		expect(span?.attributes['tsundoku.fold.closed_days']).toBe(expected.days.length);
		for (const key of ['queued_ms', 'load_ms', 'fold_ms', 'write_ms']) {
			expect(typeof span?.attributes[`tsundoku.fold.${key}`]).toBe('number');
		}
		const metric = (await meters.collect()).find(
			(m) => m.descriptor.name === 'worker_pool.task.duration',
		);
		const phases = metric!.dataPoints.map((p) => p.attributes['phase']);
		expect(phases.toSorted()).toEqual(['fold', 'load', 'queued', 'write']);
	});

	test('200 concurrent folds over 20 goals finish and keep the main loop under 20 ms (p99)', async () => {
		const pool = await startPool({ size: 8, queueMax: 300 });
		// Workers connect lazily: warm each, so the run measures folds and not connections.
		await Promise.all(goals.slice(0, 8).map((g) => pool.run(taskFor(g, '2026-03-04'), never)));
		const loop = monitorEventLoopDelay({ resolution: 1 });
		loop.enable();
		const began = performance.now();
		const tasks = Array.from({ length: 200 }, (_, i) =>
			pool.run(taskFor(goals[i % goals.length]!, i % 2 === 0 ? TODAY : '2026-03-05'), never),
		);
		const results = await Promise.all(tasks);
		const wallMs = performance.now() - began;
		loop.disable();
		const p99 = loop.percentile(99) / 1e6;
		console.log('200 folds / 20 goals', {
			wallMs: Math.round(wallMs),
			perSecond: Math.round(200 / (wallMs / 1000)),
			p99DelayMs: p99,
			maxDelayMs: loop.max / 1e6,
		});
		expect(results.every((r) => r.ok)).toBe(true);
		expect(p99).toBeLessThan(20);
	}, 30_000);

	test('aborting a task stuck in a slow query rejects with the reason at once and frees its backend', async () => {
		const pool = await startPool({ size: 1 });
		await pool.run(taskFor(goals[2]!), never); // warm
		const lock = await lockFacts();
		try {
			const controller = new AbortController();
			const running = pool.run(taskFor(goals[2]!, '2026-03-09'), controller.signal);
			const settled = running.then(
				() => 'resolved',
				(error: unknown) => error,
			);
			const blocked = await until(
				async () =>
					(await backends('tsundoku-worker-0')).some(
						(b) => b.state === 'active' && b.wait_event_type === 'Lock',
					),
				3000,
			);
			expect(blocked).toBeDefined();

			const reason = new Error('client went away');
			const t0 = performance.now();
			controller.abort(reason);
			expect(await settled).toBe(reason);
			const rejectMs = performance.now() - t0;
			// The worker turned the cancel message into pg_cancel_backend: nothing active any more.
			const freed = await until(
				async () => (await backends('tsundoku-worker-0')).every((b) => b.state !== 'active'),
				1000,
			);
			console.log('abort in a blocked query', { rejectMs, freedAfterMs: freed });
			expect(rejectMs).toBeLessThan(200);
			expect(freed).toBeDefined();
			expect(freed!).toBeLessThan(200);
		} finally {
			await lock.release();
		}
		// The worker survived the cancel and serves the next fold.
		const next = await pool.run(taskFor(goals[2]!), never);
		expect(next.ok).toBe(true);
	}, 20_000);

	test('a worker that crashes is replaced and the next task succeeds', async () => {
		await meters.collect();
		const pool = await startPool({
			size: 1,
			workerUrl: new URL('../support/workers/crashing-fold.ts', import.meta.url),
		});
		const doomed = Bun.randomUUIDv7();
		const crashed = await pool.run({ userId: doomed, goalId: doomed, today: TODAY }, never);
		expect(!crashed.ok && crashed.error).toBeInstanceOf(WorkerFailed);
		const next = await pool.run(taskFor(goals[3]!), never);
		expect(next.ok).toBe(true);
		const restarts = (await meters.collect()).find(
			(m) => m.descriptor.name === 'worker_pool.restarts',
		);
		expect(restarts?.dataPoints.map((p) => p.value)).toEqual([1]);
		expect(await pool.check()).toMatchObject({ ok: true });
	}, 20_000);

	test('a worker that ignores the cancel is killed after the deadline, its backend cancelled first', async () => {
		await meters.collect();
		const pool = await startPool({
			size: 1,
			foldTimeoutMs: 400,
			killGraceMs: 300,
			workerUrl: new URL('../support/workers/deaf-fold.ts', import.meta.url),
		});
		const t0 = performance.now();
		const result = await pool.run(taskFor(goals[4]!), never);
		const timeoutMs = performance.now() - t0;
		expect(!result.ok && result.error).toBeInstanceOf(RequestTimeout);
		expect(timeoutMs).toBeLessThan(900);
		// Cancel at 400 ms (ignored), kill at 700 ms: the 60 s query is cancelled, not left running.
		const freed = await until(
			async () => (await backends('tsundoku-deaf-fold')).every((b) => b.state !== 'active'),
			3000,
		);
		console.log('deaf worker: timeoutMs', timeoutMs, 'backend not active after (ms)', freed);
		expect(freed).toBeDefined();
		let restarts = 0;
		const counted = await until(async () => {
			const m = (await meters.collect()).find((x) => x.descriptor.name === 'worker_pool.restarts');
			restarts += m?.dataPoints.reduce((sum, p) => sum + Number(p.value), 0) ?? 0;
			return restarts > 0;
		}, 1000);
		expect(counted).toBeDefined();
		expect(restarts).toBe(1);
	}, 20_000);

	test('a full queue is refused with a 503', async () => {
		const pool = await startPool({ size: 1, queueMax: 1 });
		await pool.run(taskFor(goals[5]!), never); // warm
		const lock = await lockFacts();
		try {
			const first = pool.run(taskFor(goals[5]!, '2026-03-10'), never);
			await Bun.sleep(100);
			const queued = pool.run(taskFor(goals[5]!, '2026-03-11'), never);
			const refused = await pool.run(taskFor(goals[5]!, '2026-03-12'), never);
			expect(!refused.ok && refused.error).toBeInstanceOf(PoolSaturated);
			expect(!refused.ok && httpStatusByKind[refused.error.kind]).toBe(503);
			await lock.release();
			expect((await first).ok).toBe(true);
			expect((await queued).ok).toBe(true);
		} finally {
			await lock.release().catch(() => undefined);
		}
	}, 20_000);

	test('drain lets a running task finish and refuses new ones', async () => {
		const pool = await startPool({ size: 1 });
		await pool.run(taskFor(goals[6]!), never); // warm
		const lock = await lockFacts();
		const running = pool.run(taskFor(goals[6]!, '2026-03-10'), never);
		await Bun.sleep(100);
		let drained = false;
		const draining = pool.drain(AbortSignal.timeout(10_000)).then(() => (drained = true));
		await Bun.sleep(50);
		const refused = await pool.run(taskFor(goals[6]!), never);
		expect(!refused.ok && refused.error).toBeInstanceOf(ServiceUnavailable);
		expect(drained).toBe(false);
		await lock.release();
		expect((await running).ok).toBe(true);
		await draining;
		expect(drained).toBe(true);
	}, 20_000);

	test("a task for user A over user B's goal gets nothing (RLS)", async () => {
		const pool = await startPool();
		const snapshotsOf = async (goalId: string) =>
			(await owner.sql`select count(*)::int as n from goal_snapshot where goal_id = ${goalId}`)[0]
				.n as number;
		// B's goal has snapshots of its own, so a read that bypassed RLS would find them.
		const bs = await pool.run(taskFor(goals[8]!), never);
		expect(bs.ok).toBe(true);
		const before = await snapshotsOf(goals[8]!.goalId);
		expect(before).toBeGreaterThan(0);
		const result = await pool.run(
			{ userId: goals[7]!.userId, goalId: goals[8]!.goalId, today: TODAY },
			never,
		);
		expect(!result.ok && result.error).toBeInstanceOf(GoalNotFound);
		// Nothing was written for B's goal on A's behalf.
		expect(await snapshotsOf(goals[8]!.goalId)).toBe(before);
	});

	test('a signal already aborted rejects without reaching a worker', async () => {
		const pool = await startPool({ size: 1 });
		const reason = new Error('gone');
		await expect(pool.run(taskFor(goals[9]!), AbortSignal.abort(reason))).rejects.toBe(reason);
	});

	test('a queued task aborted by its caller leaves the queue and rejects with the reason', async () => {
		const pool = await startPool({ size: 1, queueMax: 1 });
		await pool.run(taskFor(goals[10]!), never); // warm
		const lock = await lockFacts();
		try {
			const first = pool.run(taskFor(goals[10]!, '2026-03-10'), never);
			await Bun.sleep(100);
			const controller = new AbortController();
			const queued = pool.run(taskFor(goals[10]!, '2026-03-11'), controller.signal);
			const settled = queued.then(
				() => 'resolved',
				(error: unknown) => error,
			);
			const reason = new Error('left the queue');
			controller.abort(reason);
			expect(await settled).toBe(reason);
			// Its place is free again: another task fits the queue of one.
			const again = pool.run(taskFor(goals[10]!, '2026-03-12'), never);
			await lock.release();
			expect((await first).ok).toBe(true);
			expect((await again).ok).toBe(true);
		} finally {
			await lock.release().catch(() => undefined);
		}
	}, 20_000);

	test('start fails when a worker never reports ready, within the start timeout', async () => {
		const pool = new WorkerPool(
			poolOptions(app.control, {
				size: 2,
				startTimeoutMs: 300,
				workerUrl: new URL('../support/workers/silent.ts', import.meta.url),
			}),
		);
		const t0 = performance.now();
		await expect(pool.start(AbortSignal.timeout(5000))).rejects.toBeDefined();
		expect(performance.now() - t0).toBeLessThan(1500);
		// Nothing is left: no worker alive, and no task is accepted.
		expect(await pool.check()).toMatchObject({ ok: false, detail: '0/2 workers alive' });
		const refused = await pool.run(taskFor(goals[11]!), never);
		expect(!refused.ok && refused.error).toBeInstanceOf(ServiceUnavailable);
	}, 10_000);

	test('dispose with a running and a queued task answers both ServiceUnavailable', async () => {
		const pool = await startPool({ size: 1 });
		await pool.run(taskFor(goals[12]!), never); // warm
		const lock = await lockFacts();
		try {
			const running = pool.run(taskFor(goals[12]!, '2026-03-10'), never);
			await Bun.sleep(150);
			const queued = pool.run(taskFor(goals[12]!, '2026-03-11'), never);
			await pool[Symbol.asyncDispose]();
			for (const result of await Promise.all([running, queued])) {
				expect(!result.ok && result.error).toBeInstanceOf(ServiceUnavailable);
			}
		} finally {
			await lock.release().catch(() => undefined);
		}
	}, 20_000);

	test('a crash with a query in flight has its backend cancelled', async () => {
		const pool = await startPool({
			size: 1,
			workerUrl: new URL('../support/workers/crash-in-query.ts', import.meta.url),
		});
		const result = await pool.run(taskFor(goals[13]!), never);
		expect(!result.ok && result.error).toBeInstanceOf(WorkerFailed);
		const freed = await until(
			async () => (await backends('tsundoku-crash-query')).every((b) => b.state !== 'active'),
			3000,
		);
		console.log('crash in query: backend not active after (ms)', freed);
		expect(freed).toBeDefined();
		await owner.sql`select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'tsundoku-crash-query'`;
	}, 20_000);

	test('dispose closes every worker gracefully: no worker backend is left', async () => {
		const pool = await startPool({ size: 2 });
		await Promise.all([pool.run(taskFor(goals[14]!), never), pool.run(taskFor(goals[15]!), never)]);
		const t0 = performance.now();
		await pool[Symbol.asyncDispose]();
		const disposeMs = performance.now() - t0;
		const left = async () =>
			(
				await owner.sql`select pid from pg_stat_activity where application_name like 'tsundoku-worker-%'`
			).length;
		const gone = await until(async () => (await left()) === 0, 1000);
		console.log('graceful dispose', { disposeMs, backendsGoneAfterMs: gone });
		expect(gone).toBeDefined();
		// Answered by the workers, not waited out to the close bound.
		expect(disposeMs).toBeLessThan(poolOptions(app.control).database.closeTimeoutS * 1000);
	}, 20_000);

	test('a worker that never answers close is terminated at the bound', async () => {
		const options = poolOptions(app.control);
		const handle = new WorkerHandle({
			url: new URL('../support/workers/deaf-close.ts', import.meta.url),
			init: {
				type: 'init',
				database: { ...options.database, applicationName: 'tsundoku-worker-deaf-close' },
				rules: options.rules,
				engineLibraryPath: options.engineLibraryPath,
				snapshotSteps: options.snapshotSteps,
			},
			startTimeoutMs: 5000,
			onMessage: () => {},
			onCrash: () => {},
		});
		await handle.start(AbortSignal.timeout(5000));
		expect((await backends('tsundoku-worker-deaf-close')).length).toBeGreaterThan(0);
		const t0 = performance.now();
		await handle.close(300);
		const closeMs = performance.now() - t0;
		expect(closeMs).toBeGreaterThanOrEqual(290);
		expect(closeMs).toBeLessThan(1000);
		// Terminated: its connections go with the thread.
		const gone = await until(
			async () => (await backends('tsundoku-worker-deaf-close')).length === 0,
			2000,
		);
		expect(gone).toBeDefined();
	}, 20_000);

	test('a worker that answers close does it well inside the bound', async () => {
		const options = poolOptions(app.control);
		const handle = new WorkerHandle({
			url: new URL('../../src/workers/fold.worker.ts', import.meta.url),
			init: {
				type: 'init',
				database: { ...options.database, applicationName: 'tsundoku-worker-close-ok' },
				rules: options.rules,
				engineLibraryPath: options.engineLibraryPath,
				snapshotSteps: options.snapshotSteps,
			},
			startTimeoutMs: 5000,
			onMessage: () => {},
			onCrash: () => {},
		});
		await handle.start(AbortSignal.timeout(5000));
		const t0 = performance.now();
		await handle.close(3000);
		expect(performance.now() - t0).toBeLessThan(1000);
	}, 20_000);

	test('dispose while a slot is respawning logs no failure and returns at once', async () => {
		const { logger, lines } = captureLogger();
		await rm(hangFlag, { force: true });
		const pool = await startPool({
			size: 1,
			logger,
			startTimeoutMs: 3000,
			respawnDelayMs: 5000,
			workerUrl: new URL('../support/workers/flaky-start.ts', import.meta.url),
		});
		try {
			await Bun.write(hangFlag, 'hang');
			const doomed = Bun.randomUUIDv7();
			const crashed = await pool.run({ userId: doomed, goalId: doomed, today: TODAY }, never);
			expect(!crashed.ok && crashed.error).toBeInstanceOf(WorkerFailed);
			// The replacement is starting and will not come online.
			await Bun.sleep(300);
			const t0 = performance.now();
			await pool[Symbol.asyncDispose]();
			expect(performance.now() - t0).toBeLessThan(1000);
			await Bun.sleep(300);
			expect(lines.filter((l) => String(l['msg']).includes('did not start'))).toEqual([]);
		} finally {
			await rm(hangFlag, { force: true });
		}
	}, 20_000);
});
