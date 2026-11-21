import { readFileSync } from 'node:fs';
import { appendFacts, asUser, type BunSqlDatabase, type NewFact } from '@tsundoku/db';
import type { WorkerPoolOptions } from '#src/infra/types.ts';
import { appDatabaseUrl } from './infra.ts';
import { defaults } from './env.ts';
import { silentLogger } from '@tsundoku/lib/log';
import { DEFAULT_RULES } from '@tsundoku/engines/rules';

export interface SeededGoal {
	userId: string;
	goalId: string;
}

const scenario = JSON.parse(
	readFileSync(
		new URL(
			'../../../../packages/engines/scenarios/debt-shortfall-then-payment.json',
			import.meta.url,
		),
		'utf8',
	),
) as { facts: Array<{ type: string; occurredAt: string; data: unknown }> };

/** The facts of a real scenario (a shortfall, then a payment), under fresh ids. */
export const scenarioFacts = (goalId: string): NewFact[] =>
	scenario.facts.map(
		(f) =>
			({
				id: Bun.randomUUIDv7(),
				goalId,
				type: f.type,
				v: 1,
				occurredAt: f.occurredAt,
				data: f.data,
			}) as NewFact,
	);

/** Users and their goals written for real (workers read over their own connections); `cleanup` removes them. */
export async function seedGoals(
	owner: BunSqlDatabase,
	app: BunSqlDatabase,
	count: number,
	facts: (goalId: string) => NewFact[] = scenarioFacts,
) {
	const goals: SeededGoal[] = [];
	for (let i = 0; i < count; i++) {
		const userId = Bun.randomUUIDv7();
		const goalId = Bun.randomUUIDv7();
		await owner.sql`insert into "user" (id, name, email) values (${userId}, 'fold test', ${`${userId}@example.test`})`;
		const result = await asUser(
			app,
			{ userId, signal: new AbortController().signal, operation: 'seed' },
			(tx) => appendFacts(tx, userId, facts(goalId)),
		);
		if (!result.ok) throw result.error;
		goals.push({ userId, goalId });
	}
	return {
		goals,
		cleanup: async () => {
			const ids = goals.map((g) => g.userId);
			// The cascade empties facts, snapshots and seqs.
			await owner.sql.unsafe(`delete from "user" where id = any($1::uuid[])`, [
				`{${ids.join(',')}}`,
			]);
		},
	};
}

/** Pool options for tests: the app role, short timeouts, a real database for the control pool. */
export const poolOptions = (
	control: BunSqlDatabase['control'],
	overrides: Partial<WorkerPoolOptions> = {},
): WorkerPoolOptions => ({
	size: 2,
	queueMax: 50,
	foldTimeoutMs: 3000,
	killGraceMs: 500,
	startTimeoutMs: 5000,
	respawnDelayMs: defaults.WORKER_RESPAWN_DELAY_MS,
	cancelTimeoutMs: defaults.WORKER_CANCEL_TIMEOUT_MS,
	snapshotSteps: defaults.FOLD_SNAPSHOT_STEPS,
	database: {
		url: appDatabaseUrl,
		poolMax: 2,
		idleTimeoutS: 5,
		connectTimeoutS: 3,
		closeTimeoutS: 2,
		maxLifetimeS: defaults.DB_MAX_LIFETIME_S,
		limits: { statementTimeoutMs: 30_000, lockTimeoutMs: 0, idleInTransactionTimeoutMs: 30_000 },
	},
	rules: DEFAULT_RULES,
	control,
	logger: silentLogger(),
	...overrides,
});
