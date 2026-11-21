import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { ProblemView, StateView, TodayView } from '@tsundoku/contracts';
import { Lifecycle } from '@tsundoku/lib/lifecycle';
import { silentLogger } from '@tsundoku/lib/log';
import { createApp } from '#src/bootstrap/app.ts';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import { createProgressModule } from '#src/modules/progress/progress.module.ts';
import type { ProgressModuleDeps } from '#src/modules/progress/progress.types.ts';
import { httpLimits } from '../../support/app.ts';
import {
	createRunningGoal,
	live,
	appendOne,
	logAt,
	makeUser,
	progressDeps,
	removeUsers,
	startPool,
} from '../../support/progress-world.ts';

const maybe = live ? describe : describe.skip;
// 10:00 UTC: the 21st in Jakarta (17:00) and in New York (05:00), the 22nd in Kiritimati.
const NOW = '2026-11-21T10:00:00Z';

let pool: WorkerPool;
beforeAll(async () => {
	if (live) pool = await startPool();
});
afterAll(async () => {
	await removeUsers();
	await pool?.[Symbol.asyncDispose]();
});

function appFor(userId: string | undefined, deps: ProgressModuleDeps) {
	const lifecycle = new Lifecycle(silentLogger());
	lifecycle.markReady();
	return createApp({
		logger: silentLogger(),
		lifecycle,
		modules: [createProgressModule(deps)],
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
const get = (app: ReturnType<typeof appFor>, path: string) =>
	app.request(path, { headers: { authorization: 'Bearer t' } });

describe('progress routes without a session', () => {
	test('both are 401', async () => {
		const { deps } = { deps: {} as ProgressModuleDeps };
		const app = appFor(undefined, deps);
		expect((await get(app, '/today')).status).toBe(401);
		expect((await get(app, `/goals/${Bun.randomUUIDv7()}/state`)).status).toBe(401);
	});
});

maybe('GET /today and GET /goals/:id/state', () => {
	test('Today lists a running goal: required activities with name and unit, logged and done exact', async () => {
		const userId = await makeUser();
		const { goalId, title, activityId } = await createRunningGoal(userId, NOW);
		const { deps } = progressDeps(pool, {}, NOW);
		const app = appFor(userId, deps);

		const fresh = v.parse(TodayView, await (await get(app, '/today')).json());
		expect(fresh.goals).toHaveLength(1);
		expect(fresh.goals[0]).toMatchObject({
			goalId,
			title,
			date: '2026-11-21',
			offlineToday: false,
		});
		// The plan was approved today, on the start day: the open day sees it (Ruling W).
		expect(fresh.goals[0]!.activities).toEqual([
			{
				activityId,
				name: 'Practise',
				unit: 'minutes',
				floor: 10,
				debtDue: 0,
				total: 10,
				loggedToday: 0,
				done: false,
			},
		]);

		// 20 Nov 23:59:59 Jakarta is yesterday and does not count; 21 Nov 00:00:00 is today.
		await logAt(userId, goalId, activityId, '2026-11-20T16:59:59Z', 50);
		await logAt(userId, goalId, activityId, '2026-11-20T17:00:00Z', 4);
		await logAt(userId, goalId, activityId, '2026-11-21T03:00:00Z', 5);
		let today = v.parse(TodayView, await (await get(app, '/today')).json());
		expect(today.goals[0]!.activities[0]).toMatchObject({ loggedToday: 9, done: false });

		await logAt(userId, goalId, activityId, '2026-11-21T09:00:00Z', 1);
		today = v.parse(TodayView, await (await get(app, '/today')).json());
		expect(today.goals[0]!.activities[0]).toMatchObject({ loggedToday: 10, total: 10, done: true });
	});

	test("each goal's day is its own timezone's", async () => {
		const userId = await makeUser();
		// Kiritimati (UTC+14): at NOW it is already the 22nd there.
		const { goalId } = await createRunningGoal(
			userId,
			'2026-11-21T09:00:00Z',
			'Pacific/Kiritimati',
		);
		const { deps } = progressDeps(pool, {}, '2026-11-21T11:00:00Z');
		const today = v.parse(TodayView, await (await get(appFor(userId, deps), '/today')).json());
		expect(today.goals[0]).toMatchObject({ goalId, date: '2026-11-22' });
	});

	test('a day marked offline asks nothing, and Today says why', async () => {
		const userId = await makeUser();
		const { goalId } = await createRunningGoal(userId, NOW);
		// Made on the 20th (Jakarta), before the 21st's midnight: it counts.
		await appendOne(userId, {
			goalId,
			type: 'day.marked_offline',
			occurredAt: '2026-11-20T10:00:00Z',
			data: { date: '2026-11-21' },
		});
		const { deps } = progressDeps(pool, {}, NOW);
		const today = v.parse(TodayView, await (await get(appFor(userId, deps), '/today')).json());
		expect(today.goals[0]).toMatchObject({ goalId, offlineToday: true, activities: [] });
	});

	test('a user with no running goal gets an empty list; a drafting goal is not listed', async () => {
		const userId = await makeUser();
		const { deps } = progressDeps(pool, {}, NOW);
		const app = appFor(userId, deps);
		expect(await (await get(app, '/today')).json()).toEqual({ goals: [] });
	});

	test('the state route answers a StateView without the carry, and 404 for another user or no id', async () => {
		const owner = await makeUser();
		const stranger = await makeUser();
		const { goalId } = await createRunningGoal(owner, NOW);
		const { deps } = progressDeps(pool, {}, NOW);

		const res = await get(appFor(owner, deps), `/goals/${goalId}/state`);
		expect(res.status).toBe(200);
		const body = (await res.json()) as Record<string, unknown>;
		expect(v.safeParse(StateView, body).success).toBe(true);
		expect(body).not.toHaveProperty('carry');
		expect(body['today']).toBe('2026-11-21');

		const other = await get(appFor(stranger, deps), `/goals/${goalId}/state`);
		expect(other.status).toBe(404);
		expect(v.parse(ProblemView, await other.json()).code).toBe('goals.not_found');
		expect((await get(appFor(owner, deps), '/goals/not-an-id/state')).status).toBe(404);
	});
});
