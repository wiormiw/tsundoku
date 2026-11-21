import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { appendFacts, asUser } from '@tsundoku/db';
import { GoalNotFound } from '@tsundoku/lib/errors';
import type { StateView } from '@tsundoku/contracts';
import { captureLogger } from '@tsundoku/lib/testing';
import { createStateCache } from '#src/infra/state-cache.ts';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import type { ProgressModuleDeps } from '#src/modules/progress/progress.types.ts';
import { loadState } from '#src/modules/progress/use-cases/load-state.ts';
import { openValkey } from '../../support/infra.ts';
import { seedGoals, type SeededGoal } from '../../support/fold-world.ts';
import { app, live, never, owner, progressDeps, startPool } from '../../support/progress-world.ts';

const maybe = live ? describe : describe.skip;
const TODAY = '2026-03-06';

let pool: WorkerPool;
let goal: SeededGoal;
let other: SeededGoal;
let cleanup = async () => {};

beforeAll(async () => {
	if (!live) return;
	pool = await startPool();
	const seeded = await seedGoals(owner, app, 2);
	[goal, other] = seeded.goals as [SeededGoal, SeededGoal];
	cleanup = seeded.cleanup;
});
afterAll(async () => {
	await cleanup();
	await pool?.[Symbol.asyncDispose]();
});

const input = (g: SeededGoal, today = TODAY) => ({ ...g, today });

maybe('loadState: cache, singleflight, pool', () => {
	test('100 concurrent cold requests cost one pool task and get 100 equal answers', async () => {
		const { deps, spy } = progressDeps(pool);
		const answers = await Promise.all(
			Array.from({ length: 100 }, () => loadState(deps, input(goal), never)),
		);
		expect(spy.tasks).toHaveLength(1);
		expect(answers.every((a) => a.ok)).toBe(true);
		const first = answers[0]!.ok ? answers[0]!.value : undefined;
		expect(first?.days.length).toBeGreaterThan(0);
		for (const a of answers) expect(a).toEqual(answers[0]!);
		// The answer carries no carry and no fold bookkeeping.
		expect(first).not.toHaveProperty('carry');
		expect(first).not.toHaveProperty('closedDays');

		// Warm: served from the cache, no further task.
		const again = await loadState(deps, input(goal), never);
		expect(again).toEqual(answers[0]!);
		expect(spy.tasks).toHaveLength(1);
	});

	test('without the singleflight the same herd costs one task each (the control)', async () => {
		const { deps, spy } = progressDeps(pool, { flights: { run: (_k, work, s) => work(s) } });
		await Promise.all(Array.from({ length: 20 }, () => loadState(deps, input(goal), never)));
		expect(spy.tasks).toHaveLength(20);
	});

	test('a new fact is a new key: the next request folds again and sees it', async () => {
		const { deps, spy } = progressDeps(pool);
		const before = await loadState(deps, input(goal), never);
		expect(spy.tasks).toHaveLength(1);
		const appended = await asUser(
			app,
			{ userId: goal.userId, signal: never, operation: 'test.append' },
			(tx) =>
				appendFacts(tx, goal.userId, [
					{
						id: Bun.randomUUIDv7(),
						goalId: goal.goalId,
						type: 'day.marked_offline',
						v: 1,
						occurredAt: '2026-03-06T02:00:00Z',
						data: { date: '2026-03-07' },
					},
				]),
		);
		expect(appended.ok).toBe(true);
		const after = await loadState(deps, input(goal), never);
		expect(spy.tasks).toHaveLength(2);
		expect(before.ok && after.ok && after.value.markedOffline).toEqual(['2026-03-07']);
		expect(before.ok && before.value.markedOffline).toEqual([]);
	});

	test('a new local day is a new key even with no new fact', async () => {
		const { deps, spy } = progressDeps(pool);
		await loadState(deps, input(goal, '2026-03-06'), never);
		await loadState(deps, input(goal, '2026-03-07'), never);
		expect(spy.tasks).toHaveLength(2);
	});

	test("another user's goal, and a goal that is no id, are not found", async () => {
		const { deps, spy } = progressDeps(pool);
		const stranger = await loadState(deps, { ...other, userId: goal.userId, today: TODAY }, never);
		expect(!stranger.ok && stranger.error).toBeInstanceOf(GoalNotFound);
		const bad = await loadState(deps, { userId: goal.userId, goalId: 'nope', today: TODAY }, never);
		expect(!bad.ok && bad.error).toBeInstanceOf(GoalNotFound);
		expect(spy.tasks).toHaveLength(0);
	});

	test('Valkey unreachable: the state is still answered, from the pool, with a warning', async () => {
		const { logger, lines } = captureLogger();
		const dead = openValkey('redis://127.0.0.1:1');
		const cache = createStateCache(dead, {
			prefix: 'test:',
			ttlS: 60,
			jitterRatio: 0.15,
			timeoutMs: 50,
			logger,
		});
		const { deps, spy } = progressDeps(pool, { cache });
		const answer = await loadState(deps, input(goal), never);
		expect(answer.ok).toBe(true);
		expect(spy.tasks).toHaveLength(1);
		expect(lines.some((l) => l['msg'] === 'state cache unavailable')).toBe(true);
		await dead[Symbol.asyncDispose]();
	});

	test("the flight looks in the cache again before it folds (a straggler's miss goes stale)", async () => {
		const warm = progressDeps(pool);
		const answered = await loadState(warm.deps, input(goal, '2026-03-09'), never);
		if (!answered.ok) throw answered.error;
		// A cache that misses once, then holds the state: the first get is the caller's, the second
		// is the flight's own, by which time another fold has filled it.
		let gets = 0;
		const stale: ProgressModuleDeps['cache'] = {
			get: async () => (++gets === 1 ? undefined : (answered.value as StateView)),
			set: async () => {},
		};
		const { deps, spy } = progressDeps(pool, { cache: stale });
		const result = await loadState(deps, input(goal, '2026-03-09'), never);
		expect(result).toEqual(answered);
		expect(gets).toBe(2);
		expect(spy.tasks).toHaveLength(0);
	});

	test('a caller that leaves does not stop the fold the others wait on', async () => {
		const { deps, spy } = progressDeps(pool);
		const leaving = new AbortController();
		const gone = loadState(deps, input(goal, '2026-03-08'), leaving.signal);
		const stays = loadState(deps, input(goal, '2026-03-08'), never);
		const caught = gone.catch((e: unknown) => e);
		leaving.abort(new Error('client left'));
		expect(await caught).toBeInstanceOf(Error);
		const answer = await stays;
		expect(answer.ok).toBe(true);
		expect(spy.tasks).toHaveLength(1);
	});
});
