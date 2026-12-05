import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import {
	DeviceView,
	GoalDetailView,
	GoalView,
	PushResultView,
	StateView,
	SyncPullView,
	TodayView,
	type Curriculum,
} from '@tsundoku/contracts';
import { loadEnv } from '@tsundoku/lib/config';
import { Lifecycle } from '@tsundoku/lib/lifecycle';
import { silentLogger } from '@tsundoku/lib/log';
import { mutableClock } from '@tsundoku/lib/time';
import { createApp } from '#src/bootstrap/app.ts';
import { Env } from '#src/bootstrap/config.ts';
import { buildContainer } from '#src/bootstrap/container.ts';
import { start } from '#src/bootstrap/runtime.ts';
import type { FoldTask } from '#src/infra/types.ts';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import { createProgressModule } from '#src/modules/progress/progress.module.ts';
import { testUsers } from './support/auth.ts';
import { httpLimits } from './support/app.ts';
import {
	appDatabaseUrl,
	isMigrated,
	isPostgresReachable,
	isValkeyReachable,
	ownerDatabaseUrl,
	valkeyUrl,
} from './support/infra.ts';
import {
	createRunningGoal,
	live as burstLive,
	makeUser,
	progressDeps,
	removeUsers,
	startPool,
} from './support/progress-world.ts';
import { memoryRateLimit } from './support/rate-limit.ts';
import { serveOnLoopback } from './support/serve.ts';

const live =
	(await isPostgresReachable()) &&
	(await isMigrated(ownerDatabaseUrl)) &&
	(await isValkeyReachable());
const maybe = live ? describe : describe.skip;

const users = testUsers('goals');
const password = 'correct horse 1';

// Monday 2026-11-23, 10:00 in Asia/Jakarta (UTC+7, the default timezone of a new user).
const clock = mutableClock('2026-11-23T03:00:00Z');
const env = loadEnv(Env, {
	DATABASE_URL: appDatabaseUrl,
	VALKEY_URL: valkeyUrl,
	AUTH_SECRET: 'g'.repeat(32),
	AUTH_BASE_URL: 'http://127.0.0.1:4600',
	SIGNUP_ENABLED: 'true',
	OBSERVABILITY_LEVEL: 'off',
	LOG_LEVEL: 'error',
	// No background jobs: the folds counted below are what the requests cost.
	ROLE: 'api',
});

const mails: { to: string; text: string }[] = [];

// Overrides run before any get(). The pool is read once, before start, so its `run` can be counted:
// every fold the API pays for goes through it.
const container = buildContainer(env, clock)
	.override('rateLimit', memoryRateLimit(clock))
	.override('mailer', {
		async send(message) {
			mails.push(message);
		},
	});
const folds: FoldTask[] = [];
if (live) {
	const pool: WorkerPool = container.get('workerPool');
	const run = pool.run.bind(pool);
	pool.run = (task, signal) => {
		folds.push(task);
		return run(task, signal);
	};
}

const started = live ? await start(container) : undefined;

const request = (path: string, init: RequestInit = {}) => {
	if (!started) throw new Error('not started');
	return started.app.request(path, init);
};
const send = (method: string, path: string, token: string, body?: unknown) =>
	request(path, {
		method,
		headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
const get = (path: string, token: string) => send('GET', path, token);

async function signInForReal(): Promise<{ token: string; userId: string }> {
	const address = users.email();
	const json = (body: unknown): RequestInit => ({
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
	expect(
		(await request('/auth/sign-up/email', json({ email: address, password, name: 'G' }))).status,
	).toBe(200);
	let link: string | undefined;
	for (let i = 0; i < 40 && link === undefined; i++) {
		link = mails
			.find((m) => m.to === address)
			?.text.match(/https?:\/\/\S+\/auth\/verify-email\?\S+/)?.[0];
		if (link === undefined) await Bun.sleep(25);
	}
	const verify = new URL(link ?? '');
	expect((await request(verify.pathname + verify.search)).status).toBeLessThan(400);
	const signedIn = await request('/auth/sign-in/email', json({ email: address, password }));
	expect(signedIn.status).toBe(200);
	const token = signedIn.headers.get('set-auth-token') ?? '';
	expect(token).not.toBe('');
	const userId = await users.idOf(address);
	expect(userId).toBeString();
	return { token, userId: userId! };
}

afterAll(async () => {
	await users.cleanup();
	await started?.resources[Symbol.asyncDispose]();
	await container.dispose();
	await users.close();
});

const id = () => Bun.randomUUIDv7();
const hours = (hoursToAdd: number) => clock.advance({ hours: hoursToAdd });

maybe('goals to sync, end to end through the real app', () => {
	test('a week of one goal: sign in, plan, push, state, Today, pull', async () => {
		const { token } = await signInForReal();

		// A device, registered twice: the same row.
		const deviceId = id();
		const device = { id: deviceId, platform: 'desktop', name: 'Laptop' };
		const first = v.parse(DeviceView, await (await send('POST', '/devices', token, device)).json());
		const again = v.parse(DeviceView, await (await send('POST', '/devices', token, device)).json());
		expect(again.id).toBe(first.id);

		// A goal over seven active days from today, then a plan: it starts running.
		const created = await send('POST', '/goals', token, {
			title: 'Be strong',
			areas: [{ name: 'Strength' }],
			rangeActiveDays: 7,
			startDate: '2026-11-23',
		});
		expect(created.status).toBe(201);
		const goal = v.parse(GoalView, await created.json());
		expect(goal.status).toBe('drafting');
		expect(goal.timezone).toBe('Asia/Jakarta');
		const areaId = goal.areas[0]!.id;
		const activityId = id();
		const curriculum: Curriculum = {
			areas: [
				{
					id: areaId,
					name: 'Strength',
					milestones: [
						{
							id: id(),
							title: 'Week one',
							days: 7,
							activities: [
								{
									id: activityId,
									name: 'Push-ups',
									unit: 'reps',
									floor: 20,
									stretch: 40,
									cadence: { kind: 'daily' },
								},
							],
						},
					],
				},
			],
		};
		const approved = await send('POST', `/goals/${goal.id}/plan`, token, { curriculum });
		expect(approved.status).toBe(200);
		const detail = v.parse(GoalDetailView, await approved.json());
		expect(detail.status).toBe('running');
		expect(detail.plan?.version).toBe(1);

		const log = (occurredAt: string, amount: number) => ({
			id: id(),
			goalId: goal.id,
			type: 'activity.logged' as const,
			v: 1 as const,
			occurredAt,
			data: { activityId, amount },
		});
		const mark = (type: 'day.marked_offline', occurredAt: string, date: string) => ({
			id: id(),
			goalId: goal.id,
			type,
			v: 1 as const,
			occurredAt,
			data: { date },
		});
		const push = async (facts: unknown[]) => {
			const res = await send('POST', '/facts', token, { deviceId, facts });
			expect(res.status).toBe(200);
			return v.parse(PushResultView, await res.json());
		};

		// Monday (2026-11-23): 20 reps, exactly the floor: met.
		const monday = await push([log('2026-11-23T05:00:00Z', 20)]);
		expect(monday.results.map((r) => r.outcome)).toEqual(['stored']);

		// Tuesday: 12 of 20 (short), and a mark for Wednesday made at noon Tuesday, well before
		// Wednesday's local midnight. The Tuesday log is pushed twice in one batch: the second is a duplicate.
		hours(24);
		const short = log('2026-11-24T04:00:00Z', 12);
		const tuesday = await push([
			short,
			{ ...short },
			mark('day.marked_offline', '2026-11-24T05:00:00Z', '2026-11-25'),
		]);
		expect(tuesday.results.map((r) => r.outcome)).toEqual(['stored', 'duplicate', 'stored']);

		// Wednesday morning: the day is offline, so nothing is asked of it.
		hours(24);
		const wedState = v.parse(StateView, await (await get(`/goals/${goal.id}/state`, token)).json());
		expect(wedState).toMatchObject({
			phase: 'running',
			today: '2026-11-25',
			// Monday met (k 0) and Tuesday short (k 1) are active days; endDate is start + 7 - 1.
			activeDaysUsed: 2,
			activeDaysTotal: 7,
			endDate: '2026-11-29',
			days: [
				{ date: '2026-11-23', status: 'met', k: 0 },
				{ date: '2026-11-24', status: 'short', k: 1 },
			],
			offlineToday: true,
			required: [],
			markedOffline: ['2026-11-25'],
			// Tuesday's shortfall is 20 - 12 = 8, at the base multiplier 1.25: ceil(10) = 10. Due by
			// active day 1 + dueWindowDays (2) = 3, and 2 used so far is not past it.
			debt: [{ activityId, amount: 10, overdue: false }],
			areas: [{ areaId, multiplier: 1.25, base: 1.25, replanScale: 1 }],
			// Wednesday has not closed, so November has used nothing yet; the cap is floor(30 / 3).
			allowance: [{ month: '2026-11', used: 0, cap: 10 }],
			lastSeq: tuesday.lastSeq,
		});
		const wedToday = v.parse(TodayView, await (await get('/today', token)).json());
		expect(wedToday.goals).toEqual([
			{
				goalId: goal.id,
				title: 'Be strong',
				date: '2026-11-25',
				offlineToday: true,
				activities: [],
			},
		]);

		// Thursday: a mark for Thursday made at 08:00 Thursday is after its local midnight, so it is
		// rejected; the 20 reps logged that morning are stored.
		hours(24);
		const thursday = await push([
			mark('day.marked_offline', '2026-11-26T01:00:00Z', '2026-11-26'),
			log('2026-11-26T02:00:00Z', 20),
		]);
		expect(thursday.results.map((r) => [r.outcome, r.reason])).toEqual([
			['rejected', 'offline_mark_too_late'],
			['stored', undefined],
		]);

		// Friday (today): 15 reps so far.
		hours(24);
		const friday = await push([log('2026-11-27T02:00:00Z', 15)]);
		expect(BigInt(friday.lastSeq)).toBeGreaterThan(BigInt(thursday.lastSeq));

		const friPath = `/goals/${goal.id}/state`;
		const friState = v.parse(StateView, await (await get(friPath, token)).json());
		expect(friState).toMatchObject({
			phase: 'running',
			today: '2026-11-27',
			// Monday met (k 0), Tuesday short (k 1), Wednesday offline (no k), Thursday met (k 2).
			activeDaysUsed: 3,
			activeDaysTotal: 7,
			// The offline day pushes the end out by one: start + (7 + 1) - 1.
			endDate: '2026-11-30',
			days: [
				{ date: '2026-11-23', status: 'met', k: 0 },
				{ date: '2026-11-24', status: 'short', k: 1 },
				{ date: '2026-11-25', status: 'offline', k: null },
				{ date: '2026-11-26', status: 'met', k: 2 },
			],
			offlineToday: false,
			// Floor 20 plus the owed 10, capped at floor * (dailyCapRatio 1.5 - 1) = 10: 30.
			required: [{ activityId, floor: 20, debtDue: 10, total: 30 }],
			markedOffline: [],
			// Thursday logged only the floor, so nothing paid the debt; 3 used is not past dueBy 3.
			debt: [{ activityId, amount: 10, overdue: false }],
			areas: [{ areaId, multiplier: 1.25, base: 1.25, replanScale: 1 }],
			// Wednesday's offline day is the one allowance use.
			allowance: [{ month: '2026-11', used: 1, cap: 10 }],
			// The highest seq on a closed day (through Thursday): Friday's log is not in it.
			lastSeq: thursday.lastSeq,
		});

		const today = v.parse(TodayView, await (await get('/today', token)).json());
		expect(today.goals).toEqual([
			{
				goalId: goal.id,
				title: 'Be strong',
				date: '2026-11-27',
				offlineToday: false,
				activities: [
					{
						activityId,
						floor: 20,
						debtDue: 10,
						total: 30,
						name: 'Push-ups',
						unit: 'reps',
						loggedToday: 15,
						done: false,
					},
				],
			},
		]);

		// Pull from nothing: all seven stored facts in seq order, with the goal, its plan and its state.
		const everything = v.parse(SyncPullView, await (await get('/sync/pull', token)).json());
		expect(everything.facts.map((f) => f.type)).toEqual([
			'goal.created',
			'plan.approved',
			'activity.logged',
			'activity.logged',
			'day.marked_offline',
			'activity.logged',
			'activity.logged',
		]);
		expect(everything.hasMore).toBe(false);
		expect(everything.nextSince).toBe(friday.lastSeq);
		expect(everything.goals?.map((g) => [g.id, g.plan?.version])).toEqual([[goal.id, 1]]);
		expect(everything.states).toEqual([{ goalId: goal.id, state: friState }]);

		// Pull in pages of three, from the middle on: the last page alone carries goals and states.
		const page1 = v.parse(SyncPullView, await (await get('/sync/pull?limit=3', token)).json());
		expect(page1.facts).toHaveLength(3);
		expect(page1.hasMore).toBe(true);
		expect(page1.goals).toBeUndefined();
		expect(page1.nextSince).toBe(everything.facts[2]!.seq);
		const page2 = v.parse(
			SyncPullView,
			await (await get(`/sync/pull?limit=3&since=${page1.nextSince}`, token)).json(),
		);
		expect(page2.facts.map((f) => f.seq)).toEqual(everything.facts.slice(3, 6).map((f) => f.seq));
		expect(page2.hasMore).toBe(true);
		const page3 = v.parse(
			SyncPullView,
			await (await get(`/sync/pull?limit=3&since=${page2.nextSince}`, token)).json(),
		);
		expect(page3.facts.map((f) => f.seq)).toEqual([everything.facts[6]!.seq]);
		expect(page3.hasMore).toBe(false);
		expect(page3.states).toEqual(everything.states);

		// Caught up: nothing after the last seq.
		const empty = v.parse(
			SyncPullView,
			await (await get(`/sync/pull?since=${everything.nextSince}`, token)).json(),
		);
		expect(empty.facts).toEqual([]);
		expect(empty.nextSince).toBe(everything.nextSince);

		// The cache did its job: one fold for Wednesday's state, one for Friday's (a new lastSeq and
		// date are a new key), and Today and every pull above reused them.
		expect(folds.map((f) => f.today)).toEqual(['2026-11-25', '2026-11-27']);
	});
});

const maybeBurst = burstLive ? describe : describe.skip;

maybeBurst('a herd of state requests', () => {
	let pool: WorkerPool;
	beforeAll(async () => {
		pool = await startPool();
	});
	afterAll(async () => {
		await removeUsers();
		await pool?.[Symbol.asyncDispose]();
	});

	test('200 concurrent requests over 10 goals cost at most one fold per goal, then none', async () => {
		// Ten goals across four users (the three-area cap holds a user to three one-area goals).
		const owners = await Promise.all([makeUser(), makeUser(), makeUser(), makeUser()]);
		const goals: { userId: string; goalId: string }[] = [];
		for (let i = 0; i < 10; i++) {
			const userId = owners[Math.floor(i / 3)]!;
			goals.push({ userId, goalId: (await createRunningGoal(userId)).goalId });
		}

		const { deps, spy } = progressDeps(pool);
		const lifecycle = new Lifecycle(silentLogger());
		lifecycle.markReady();
		const api = createApp({
			logger: silentLogger(),
			lifecycle,
			modules: [createProgressModule(deps)],
			authenticate: async (headers) => {
				const userId = headers.get('x-test-user');
				return userId === null
					? undefined
					: {
							user: { id: userId, email: 'b@example.test', name: 'B', emailVerified: true },
							sessionId: 's',
						};
			},
			...httpLimits,
			debugRoutes: false,
		});
		const server = serveOnLoopback((req) => api.fetch(req));
		try {
			const burst = () =>
				Promise.all(
					Array.from({ length: 200 }, (_, i) => {
						const { userId, goalId } = goals[i % goals.length]!;
						return fetch(`http://127.0.0.1:${server.port}/goals/${goalId}/state`, {
							headers: { authorization: 'Bearer t', 'x-test-user': userId },
						});
					}),
				);

			const cold = await burst();
			expect(cold.map((r) => r.status).filter((s) => s !== 200)).toEqual([]);
			expect(spy.tasks.length).toBeGreaterThan(0);
			expect(spy.tasks.length).toBeLessThanOrEqual(10);
			// A goal's key holds its lastSeq, which no request changed: one fold each, at most.
			for (const { goalId } of goals) {
				expect(spy.tasks.filter((t) => t.goalId === goalId).length).toBeLessThanOrEqual(1);
			}
			for (const res of cold) v.parse(StateView, await res.json());

			const folded = spy.tasks.length;
			const warm = await burst();
			expect(warm.map((r) => r.status).filter((s) => s !== 200)).toEqual([]);
			expect(spy.tasks.length).toBe(folded);
		} finally {
			await server.stop(true);
		}
	});
});
