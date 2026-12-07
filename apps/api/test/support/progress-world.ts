import {
	appendFacts,
	asUser,
	insertGoal,
	insertPlan,
	setGoalStatus,
	type BunSqlDatabase,
	type NewFact,
} from '@tsundoku/db';
import type { Curriculum } from '@tsundoku/contracts';
import { silentLogger } from '@tsundoku/lib/log';
import { Singleflight } from '@tsundoku/lib/singleflight';
import { mutableClock } from '@tsundoku/lib/time';
import { WorkerPool } from '#src/infra/worker-pool.ts';
import type { FoldTask } from '#src/infra/types.ts';
import type { ProgressModuleDeps } from '#src/modules/progress/progress.types.ts';
import { loadState } from '#src/modules/progress/use-cases/load-state.ts';
import type { StateLoader } from '#src/infra/types.ts';
import { poolOptions } from './fold-world.ts';
import { memoryStateCache } from './state-cache.ts';
import { isMigrated, isPostgresReachable, openDatabase, ownerDatabaseUrl } from './infra.ts';

export const live = (await isPostgresReachable()) && (await isMigrated(ownerDatabaseUrl));
export const owner = openDatabase(ownerDatabaseUrl, 2);
/** The API's own role, so row-level security applies as in production. */
export const app = openDatabase();
export const never = new AbortController().signal;

/** A pool whose runs are counted: the number of folds a request path really cost. */
export function spyPool(pool: WorkerPool) {
	const tasks: FoldTask[] = [];
	return {
		tasks,
		run: (task: FoldTask, signal: AbortSignal) => {
			tasks.push(task);
			return pool.run(task, signal);
		},
	} satisfies Pick<WorkerPool, 'run'> & { tasks: FoldTask[] };
}

export async function startPool(db: BunSqlDatabase = app): Promise<WorkerPool> {
	const pool = new WorkerPool(poolOptions(db.control, { size: 2, queueMax: 200 }));
	await pool.start(AbortSignal.timeout(10_000));
	return pool;
}

/** Deps over a real pool (spied) and the in-memory cache, at a fixed time. */
export function progressDeps(
	pool: WorkerPool,
	overrides: Partial<ProgressModuleDeps> = {},
	now = '2026-11-21T10:00:00Z',
) {
	const spy = spyPool(pool);
	const clock = mutableClock(now);
	const deps: ProgressModuleDeps = {
		database: app,
		logger: silentLogger(),
		clock,
		pool: spy,
		cache: memoryStateCache(clock, 3600),
		flights: new Singleflight(),
		...overrides,
	};
	return { deps, spy, clock };
}

/** The ids `createRunningGoal` made, for a test that shapes its own plan. */
export interface PlanIds {
	areaId: string;
	activityId: string;
}

/**
 * A user with a running goal (by default one area, one 30-day milestone, one daily activity, floor
 * 10), committed for the workers to read. `shape` gives another plan over the same ids.
 */
export async function createRunningGoal(
	userId: string,
	now = '2026-11-21T10:00:00Z',
	timezone = 'Asia/Jakarta',
	shape?: (ids: PlanIds) => Curriculum,
): Promise<{ goalId: string; title: string; activityId: string }> {
	const goalId = Bun.randomUUIDv7();
	const areaId = Bun.randomUUIDv7();
	const activityId = Bun.randomUUIDv7();
	const startDate = Temporal.Instant.from(now)
		.toZonedDateTimeISO(timezone)
		.toPlainDate()
		.toString();
	const curriculum: Curriculum = shape?.({ areaId, activityId }) ?? {
		areas: [
			{
				id: areaId,
				name: 'A',
				milestones: [
					{
						id: Bun.randomUUIDv7(),
						title: 'All',
						days: 30,
						activities: [
							{
								id: activityId,
								name: 'Practise',
								unit: 'minutes',
								floor: 10,
								stretch: 30,
								cadence: { kind: 'daily' },
							},
						],
					},
				],
			},
		],
	};
	const result = await asUser(
		app,
		{ userId, signal: never, operation: 'test.goal' },
		async (tx) => {
			await insertGoal(tx, {
				id: goalId,
				userId,
				title: 'Be good at things',
				status: 'drafting',
				rangeActiveDays: 30,
				startDate,
				timezone,
				offlineCapPerMonth: null,
				areas: [{ id: areaId, name: 'A', position: 0 }],
			});
			await insertPlan(tx, { goalId, userId, version: 1, curriculum, approvedAt: now });
			await setGoalStatus(tx, userId, goalId, 'running');
			return appendFacts(tx, userId, [
				{
					id: Bun.randomUUIDv7(),
					goalId,
					type: 'goal.created',
					v: 1,
					occurredAt: now,
					data: {
						title: 'Be good at things',
						areas: [{ id: areaId, name: 'A' }],
						rangeActiveDays: 30,
						startDate,
						timezone,
						caps: {},
					},
				},
				{
					id: Bun.randomUUIDv7(),
					goalId,
					type: 'plan.approved',
					v: 1,
					occurredAt: now,
					data: { planVersion: 1, curriculum },
				},
			]);
		},
	);
	if (!result.ok) throw result.error;
	return { goalId, title: 'Be good at things', activityId };
}

export async function appendOne(userId: string, fact: Omit<NewFact, 'id' | 'v'>): Promise<void> {
	const result = await asUser(app, { userId, signal: never, operation: 'test.append' }, (tx) =>
		appendFacts(tx, userId, [{ ...fact, id: Bun.randomUUIDv7(), v: 1 } as NewFact]),
	);
	if (!result.ok) throw result.error;
}

export const logAt = (
	userId: string,
	goalId: string,
	activityId: string,
	occurredAt: string,
	amount: number,
) =>
	appendOne(userId, {
		goalId,
		type: 'activity.logged',
		occurredAt,
		data: { activityId, amount },
	});

const users: string[] = [];

/** A user row, removed by `removeUsers` (the cascade empties everything of theirs). */
export async function makeUser(): Promise<string> {
	const id = Bun.randomUUIDv7();
	await owner.sql`insert into "user" (id, name, email) values (${id}, 'progress test', ${`${id}@example.test`})`;
	users.push(id);
	return id;
}

export async function removeUsers(): Promise<void> {
	const ids = users.splice(0);
	if (ids.length === 0) return;
	await owner.sql.unsafe(`delete from "user" where id = any($1::uuid[])`, [`{${ids.join(',')}}`]);
}

/** What bootstrap hands the sync module: the progress use case over the same deps. */
export const stateLoader =
	(deps: ProgressModuleDeps): StateLoader =>
	(input, signal) =>
		loadState(deps, input, signal);
