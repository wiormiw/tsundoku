import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { appendFacts, asUser } from '@tsundoku/db';
import { ProblemView, SyncPullView } from '@tsundoku/contracts';
import { Lifecycle } from '@tsundoku/lib/lifecycle';
import { silentLogger } from '@tsundoku/lib/log';
import { createApp } from '#src/bootstrap/app.ts';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import { createSyncModule } from '#src/modules/sync/sync.module.ts';
import type { SyncModuleDeps } from '#src/modules/sync/sync.types.ts';
import { httpLimits } from '../../support/app.ts';
import {
	app as database,
	createRunningGoal,
	live,
	logAt,
	makeUser,
	never,
	progressDeps,
	removeUsers,
	startPool,
	stateLoader,
} from '../../support/progress-world.ts';

const maybe = live ? describe : describe.skip;
const NOW = '2026-11-21T10:00:00Z';

let pool: WorkerPool;
beforeAll(async () => {
	if (live) pool = await startPool();
});
afterAll(async () => {
	await removeUsers();
	await pool?.[Symbol.asyncDispose]();
});

function syncDeps(pullPageMax = 500): SyncModuleDeps {
	const { deps: progress, clock } = progressDeps(pool, {}, NOW);
	return {
		database,
		logger: silentLogger(),
		clock,
		pullPageMax,
		loadState: stateLoader(progress),
	};
}

function appFor(userId: string | undefined, deps: SyncModuleDeps) {
	const lifecycle = new Lifecycle(silentLogger());
	lifecycle.markReady();
	return createApp({
		logger: silentLogger(),
		lifecycle,
		modules: [createSyncModule(deps)],
		authenticate: async () =>
			userId === undefined
				? undefined
				: {
						user: { id: userId, email: 'a@example.test', name: 'T', emailVerified: true },
						sessionId: 's',
					},
		...httpLimits,
		debugRoutes: false,
	});
}
const pull = (a: ReturnType<typeof appFor>, query: string) =>
	a.request(`/sync/pull${query}`, { headers: { authorization: 'Bearer t' } });

/** `count` more logged activities for a goal, appended in one transaction. */
async function logMany(userId: string, goalId: string, activityId: string, count: number) {
	const result = await asUser(database, { userId, signal: never, operation: 'test.bulk' }, (tx) =>
		appendFacts(
			tx,
			userId,
			Array.from({ length: count }, (_, i) => ({
				id: Bun.randomUUIDv7(),
				goalId,
				type: 'activity.logged' as const,
				v: 1 as const,
				occurredAt: '2026-11-21T08:00:00Z',
				data: { activityId, amount: i % 5 },
			})),
		),
	);
	if (!result.ok) throw result.error;
}

describe('GET /sync/pull without a session', () => {
	test('is 401', async () => {
		const app = appFor(undefined, {} as SyncModuleDeps);
		expect((await pull(app, '')).status).toBe(401);
	});
});

maybe('GET /sync/pull', () => {
	test('1,200 facts come in 3 pages with no gap or repeat; only the last carries goals and states', async () => {
		const userId = await makeUser();
		const { goalId, activityId } = await createRunningGoal(userId, NOW);
		await logMany(userId, goalId, activityId, 1198);
		const app = appFor(userId, syncDeps(500));

		const seen: string[] = [];
		const pages: SyncPullView[] = [];
		let since = '0';
		for (;;) {
			const res = await pull(app, `?since=${since}&limit=500`);
			expect(res.status).toBe(200);
			const page = v.parse(SyncPullView, await res.json());
			pages.push(page);
			seen.push(...page.facts.map((f) => f.seq));
			since = page.nextSince;
			if (!page.hasMore) break;
		}
		expect(pages.map((p) => p.facts.length)).toEqual([500, 500, 200]);
		expect(pages.map((p) => p.hasMore)).toEqual([true, true, false]);
		expect(seen).toEqual(Array.from({ length: 1200 }, (_, i) => String(i + 1)));
		expect(pages[0]!.goals).toBeUndefined();
		expect(pages[0]!.states).toBeUndefined();
		expect(pages[1]!.goals).toBeUndefined();
		const last = pages[2]!;
		expect(last.nextSince).toBe('1200');
		expect(last.goals).toHaveLength(1);
		expect(last.goals![0]).toMatchObject({ id: goalId, status: 'running' });
		expect(last.goals![0]!.plan?.version).toBe(1);
		expect(last.states).toHaveLength(1);
		expect(last.states![0]).toMatchObject({
			goalId,
			state: { phase: 'running', today: '2026-11-21' },
		});
	});

	test('a since past the end is an empty last page that keeps since', async () => {
		const userId = await makeUser();
		await createRunningGoal(userId, NOW);
		const page = v.parse(
			SyncPullView,
			await (await pull(appFor(userId, syncDeps()), '?since=9999')).json(),
		);
		expect(page).toMatchObject({ facts: [], nextSince: '9999', hasMore: false });
		expect(page.goals).toHaveLength(1);
	});

	test('no query pulls from the start at the page ceiling; a larger limit is served as the ceiling', async () => {
		const userId = await makeUser();
		const { goalId, activityId } = await createRunningGoal(userId, NOW);
		await logMany(userId, goalId, activityId, 5);
		const app = appFor(userId, syncDeps(4));
		const first = v.parse(SyncPullView, await (await pull(app, '')).json());
		expect(first.facts.map((f) => f.seq)).toEqual(['1', '2', '3', '4']);
		expect(first.hasMore).toBe(true);
		const big = v.parse(SyncPullView, await (await pull(app, '?limit=1000')).json());
		expect(big.facts).toHaveLength(4);
		const rest = v.parse(SyncPullView, await (await pull(app, '?since=4&limit=1')).json());
		expect(rest).toMatchObject({ nextSince: '5', hasMore: true });
	});

	test("another user's facts, goals and states never appear", async () => {
		const mine = await makeUser();
		const theirs = await makeUser();
		await createRunningGoal(mine, NOW);
		const other = await createRunningGoal(theirs, NOW);
		await logAt(theirs, other.goalId, other.activityId, '2026-11-21T08:00:00Z', 3);
		const page = v.parse(SyncPullView, await (await pull(appFor(mine, syncDeps()), '')).json());
		expect(page.facts).toHaveLength(2);
		expect(page.facts.every((f) => f.goalId !== other.goalId)).toBe(true);
		expect(page.goals!.map((g) => g.id)).not.toContain(other.goalId);
		expect(page.states!.map((s) => s.goalId)).not.toContain(other.goalId);
	});

	test('a user with nothing gets an empty last page', async () => {
		const userId = await makeUser();
		const page = v.parse(SyncPullView, await (await pull(appFor(userId, syncDeps()), '')).json());
		expect(page).toEqual({ facts: [], nextSince: '0', hasMore: false, goals: [], states: [] });
	});

	test('a bad since or limit is a 400', async () => {
		const userId = await makeUser();
		const app = appFor(userId, syncDeps());
		for (const query of [
			'?since=-1',
			'?since=abc',
			'?since=1.5',
			'?since=9223372036854775808',
			'?limit=0',
			'?limit=-3',
			'?limit=ten',
		]) {
			const res = await pull(app, query);
			expect(res.status, query).toBe(400);
			expect(v.parse(ProblemView, await res.json()).status).toBe(400);
		}
	});
});
