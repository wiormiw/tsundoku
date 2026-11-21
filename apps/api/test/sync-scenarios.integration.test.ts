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
import { SyncScenario } from '@tsundoku/contracts';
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
		});
	}
});
