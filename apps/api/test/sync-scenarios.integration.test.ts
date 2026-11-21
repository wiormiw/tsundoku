import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import * as v from 'valibot';
import {
	appendFacts,
	asUser,
	insertGoal,
	insertPlan,
	setGoalStatus,
	type NewFact,
} from '@tsundoku/db';
import { SyncPullView, SyncScenario } from '@tsundoku/contracts';
import { Lifecycle } from '@tsundoku/lib/lifecycle';
import { silentLogger } from '@tsundoku/lib/log';
import { createApp } from '#src/bootstrap/app.ts';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import { createGoalsModule } from '#src/modules/goals/goals.module.ts';
import { createHealthModule } from '#src/modules/health/health.module.ts';
import { createJournalModule } from '#src/modules/journal/journal.module.ts';
import { createProgressModule } from '#src/modules/progress/progress.module.ts';
import { createSyncModule } from '#src/modules/sync/sync.module.ts';
import { httpLimits } from './support/app.ts';
import { defaults } from './support/env.ts';
import {
	app as database,
	live,
	makeUser,
	never,
	progressDeps,
	removeUsers,
	startPool,
	stateLoader,
} from './support/progress-world.ts';
import { mismatches } from './support/scenario-match.ts';

// The fixtures the Rust and Kotlin clients share: each `server` step is sent to the real app for a
// fresh user on a fixed clock, and the answer must match. `event` and `cancel` steps are the
// clients' own, and `given`/`expect` describe their local state, which this test does not touch.
const dir = new URL('../../../packages/contracts/sync-scenarios/', import.meta.url);
const files = readdirSync(dir)
	.filter((file) => file.endsWith('.json'))
	.sort();

const maybe = live ? describe : describe.skip;

let pool: WorkerPool;
beforeAll(async () => {
	if (live) pool = await startPool();
});
// Fact ids are global, and every scenario seeds the same ones: each starts from no user at all.
afterEach(removeUsers);
afterAll(async () => {
	await removeUsers();
	await pool?.[Symbol.asyncDispose]();
});

async function seedServer(userId: string, seed: SyncScenario['seed']): Promise<void> {
	const result = await asUser(
		database,
		{ userId, signal: never, operation: 'test.scenario_seed' },
		async (tx) => {
			for (const goal of seed.goals) {
				await insertGoal(tx, {
					id: goal.id,
					userId,
					title: goal.title,
					status: 'drafting',
					rangeActiveDays: goal.rangeActiveDays,
					startDate: goal.startDate,
					timezone: goal.timezone,
					offlineCapPerMonth: goal.offlineCapPerMonth,
					areas: goal.areas.map((a, position) => ({ ...a, position })),
				});
				const plan = seed.plans.find((p) => p.goalId === goal.id);
				if (plan !== undefined) {
					await insertPlan(tx, { ...plan, userId });
					await setGoalStatus(tx, userId, goal.id, goal.status);
				}
			}
			return appendFacts(tx, userId, seed.facts as NewFact[]);
		},
	);
	if (!result.ok) throw result.error;
}

function appFor(userId: string, now: string) {
	const { deps: progress, clock } = progressDeps(pool, {}, now);
	const lifecycle = new Lifecycle(silentLogger());
	lifecycle.markReady();
	const logger = silentLogger();
	return createApp({
		logger,
		lifecycle,
		modules: [
			createHealthModule({
				lifecycle,
				logger,
				checks: async () => ({ database: { ok: true }, valkey: { ok: true } }),
				budgetMs: httpLimits.budgetMs,
			}),
			createGoalsModule({ database, logger, clock }),
			createJournalModule({ database, logger, factsPushMax: defaults.FACTS_PUSH_MAX }),
			createProgressModule(progress),
			createSyncModule({
				database,
				logger,
				clock,
				pullPageMax: defaults.SYNC_PULL_PAGE_MAX,
				loadState: stateLoader(progress),
			}),
		],
		authenticate: async () => ({
			user: { id: userId, email: 'a@example.test', name: 'T', emailVerified: true },
			sessionId: 's',
		}),
		...httpLimits,
		debugRoutes: false,
	});
}

type Local = SyncScenario['given']['local'];

/**
 * What the server disagrees with in a client's `local` rows: each row is matched, by the same
 * rules as a response, with the server's row of the same seq (facts), id (goals) or goal (plans,
 * states). A client holds a subset of what the server has, so a row the server lacks is the error.
 */
function localMismatches(local: Local, pulled: SyncPullView): string[] {
	const goals = pulled.goals ?? [];
	const missing = (what: string) => [`server has no ${what}`];
	return [
		...local.facts.flatMap((f) => {
			const server = pulled.facts.find((s) => s.seq === f.seq);
			return server === undefined
				? missing(`fact ${f.seq}`)
				: mismatches(f, server, `fact ${f.seq}`);
		}),
		...local.goals.flatMap((g) => {
			const { plan: _plan, ...server } = goals.find((s) => s.id === g.id) ?? {};
			return 'id' in server ? mismatches(g, server, `goal ${g.id}`) : missing(`goal ${g.id}`);
		}),
		...local.plans.flatMap((p) => {
			const server = goals.find((s) => s.id === p.goalId)?.plan;
			return server === null || server === undefined
				? missing(`plan of ${p.goalId}`)
				: mismatches(p, { goalId: p.goalId, ...server }, `plan of ${p.goalId}`);
		}),
		...local.states.flatMap((st) => {
			const server = (pulled.states ?? []).find((s) => s.goalId === st.goalId);
			return server === undefined
				? missing(`state of ${st.goalId}`)
				: mismatches(st, server, `state of ${st.goalId}`);
		}),
	];
}

async function pullAll(app: ReturnType<typeof appFor>): Promise<SyncPullView> {
	const res = await app.request('/sync/pull', { headers: { authorization: 'Bearer t' } });
	return v.parse(SyncPullView, await res.json());
}

describe('the fixture files', () => {
	test('each parses, and its rows hold nothing the wire schemas would strip', async () => {
		expect(files.length).toBeGreaterThan(0);
		for (const file of files) {
			const raw: unknown = await Bun.file(new URL(file, dir)).json();
			const parsed = v.safeParse(SyncScenario, raw);
			expect(parsed.issues, file).toBeUndefined();
			expect(parsed.output, file).toEqual(raw as SyncScenario);
		}
	});
});

maybe('replaying the server steps of each scenario', () => {
	for (const file of files) {
		test(file, async () => {
			const scenario = v.parse(SyncScenario, await Bun.file(new URL(file, dir)).json());
			const userId = await makeUser();
			await seedServer(userId, scenario.seed);
			const app = appFor(userId, scenario.now);
			// The client's starting rows are ones it pulled, so the server holds them too.
			expect(localMismatches(scenario.given.local, await pullAll(app)), `${file} given`).toEqual(
				[],
			);

			for (const [i, step] of scenario.steps.entries()) {
				if (step.kind !== 'server') continue;
				const { request, response } = step;
				const res = await app.request(request.path, {
					method: request.method,
					headers: {
						authorization: 'Bearer t',
						...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
					},
					...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
				});
				const body: unknown = await res.json();
				const label = `${file} step ${i} ${request.method} ${request.path}`;
				expect(res.status, label).toBe(response.status);
				expect(mismatches(response.body, body), label).toEqual([]);
			}
			// And the rows it ends with must be ones the server could have handed it.
			expect(localMismatches(scenario.expect.local, await pullAll(app)), `${file} expect`).toEqual(
				[],
			);
		});
	}
});
