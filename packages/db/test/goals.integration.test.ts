import { afterAll, describe, expect, test } from 'bun:test';
import type { Curriculum } from '@tsundoku/contracts';
import {
	BunSqlDatabase,
	activeAreaCount,
	asUser,
	currentPlan,
	goalsOf,
	insertGoal,
	insertPlan,
	setGoalStatus,
	touchDevice,
	upsertDevice,
	user,
	type NewGoal,
	type Tx,
} from '@tsundoku/db';
import { ok } from '@tsundoku/lib/result';
import { withRollback } from '@tsundoku/db/testing';
import { appUrl, isReachable, testOptions } from './support.ts';

// The app login, not the owner: the policies must hold for the role the API really connects as.
const app = new BunSqlDatabase(testOptions({ url: appUrl, poolMax: 2 }));
afterAll(() => app[Symbol.asyncDispose]());

const live = await isReachable();
const migrated =
	live &&
	((await app.sql.unsafe(`SELECT to_regclass('public.goal') AS t`))[0]?.t as unknown) != null;

const signal = new AbortController().signal;

// Users are made on the outer rolled-back transaction (the user table has no policy); the work runs
// under asUser on that same transaction, so row-level security applies as it does for the API.
const world = async (
	work: (
		as: <T>(userId: string, run: (tx: Tx) => Promise<T>) => Promise<T>,
		mk: () => Promise<string>,
	) => Promise<void>,
): Promise<void> =>
	withRollback(app.db, async (outer) => {
		const mk = async (): Promise<string> => {
			const id = Bun.randomUUIDv7();
			await outer.insert(user).values({ id, name: 'u', email: `${id}@example.test` });
			return id;
		};
		const target = { db: outer, control: app.db };
		const as = <T>(userId: string, run: (tx: Tx) => Promise<T>): Promise<T> =>
			asUser(target, { userId, signal, operation: 'goals.test' }, async (t) =>
				ok(await run(t)),
			).then((r) => {
				if (!r.ok) throw new Error('unexpected err');
				return r.value;
			});
		await work(as, mk);
	});

const goalOf = (userId: string, areas: number, over: Partial<NewGoal> = {}): NewGoal => ({
	id: Bun.randomUUIDv7(),
	userId,
	title: 'learn',
	status: 'running',
	rangeActiveDays: 90,
	startDate: '2026-03-01',
	timezone: 'Asia/Jakarta',
	offlineCapPerMonth: null,
	areas: Array.from({ length: areas }, (_, i) => ({
		id: Bun.randomUUIDv7(),
		name: `area ${i}`,
		position: i,
	})),
	...over,
});

const curriculum = (): Curriculum => ({
	areas: [
		{
			id: Bun.randomUUIDv7(),
			name: 'a',
			milestones: [
				{
					id: Bun.randomUUIDv7(),
					title: 'm',
					days: 10,
					activities: [
						{
							id: Bun.randomUUIDv7(),
							name: 'x',
							unit: 'reps',
							floor: 1,
							stretch: 2,
							cadence: { kind: 'daily' },
						},
					],
				},
			],
		},
	],
});

describe.skipIf(!migrated)('goals, areas, plans and devices', () => {
	test('a goal round-trips with its areas and plan, and the plan version moves', () =>
		world(async (as, mk) => {
			const userId = await mk();
			await as(userId, async (tx) => {
				const g = goalOf(userId, 2);
				const row = await insertGoal(tx, g);
				expect(row).toMatchObject({
					id: g.id,
					status: 'running',
					planVersion: null,
					startDate: '2026-03-01',
				});
				expect(await currentPlan(tx, userId, g.id)).toBeUndefined();
				const at1 = '2026-03-01T00:00:00.000Z';
				await insertPlan(tx, {
					goalId: g.id,
					userId,
					version: 1,
					curriculum: curriculum(),
					approvedAt: at1,
				});
				const c2 = curriculum();
				const at2 = '2026-03-10T00:00:00.000Z';
				await insertPlan(tx, { goalId: g.id, userId, version: 2, curriculum: c2, approvedAt: at2 });
				expect(await currentPlan(tx, userId, g.id)).toEqual({
					version: 2,
					curriculum: c2,
					approvedAt: at2,
				});
				expect((await goalsOf(tx, userId))[0]?.planVersion).toBe(2);
				expect((await setGoalStatus(tx, userId, g.id, 'ended'))?.status).toBe('ended');
				expect(await setGoalStatus(tx, userId, Bun.randomUUIDv7(), 'ended')).toBeUndefined();
			});
		}));

	test('activeAreaCount counts drafting, running and retrospective goals only', () =>
		world(async (as, mk) => {
			const userId = await mk();
			const other = await mk();
			await as(userId, async (tx) => {
				await insertGoal(tx, goalOf(userId, 1, { status: 'drafting' }));
				await insertGoal(tx, goalOf(userId, 2, { status: 'running' }));
				await insertGoal(tx, goalOf(userId, 3, { status: 'retrospective' }));
				await insertGoal(tx, goalOf(userId, 3, { status: 'ended' }));
				expect(await activeAreaCount(tx, userId)).toBe(6);
			});
			expect(await as(other, (tx) => activeAreaCount(tx, other))).toBe(0);
		}));

	test('devices upsert by id and touch moves last_seen_at', () =>
		world(async (as, mk) => {
			const userId = await mk();
			await as(userId, async (tx) => {
				const id = Bun.randomUUIDv7();
				const a = await upsertDevice(tx, { id, userId, platform: 'desktop', name: 'pc' });
				const b = await upsertDevice(tx, { id, userId, platform: 'android', name: 'phone' });
				expect(b).toMatchObject({ id, platform: 'android', name: 'phone' });
				expect(b.lastSeenAt.getTime()).toBeGreaterThanOrEqual(a.lastSeenAt.getTime());
				expect(await touchDevice(tx, userId, id)).toBe(true);
				expect(await touchDevice(tx, userId, Bun.randomUUIDv7())).toBe(false);
			});
		}));

	test('a user sees and changes only their own rows', () =>
		world(async (as, mk) => {
			const alice = await mk();
			const bob = await mk();
			const g = goalOf(alice, 1);
			const deviceId = Bun.randomUUIDv7();
			await as(alice, async (tx) => {
				await insertGoal(tx, g);
				await upsertDevice(tx, { id: deviceId, userId: alice, platform: 'other', name: 'x' });
				const approvedAt = '2026-03-01T00:00:00.000Z';
				await insertPlan(tx, {
					goalId: g.id,
					userId: alice,
					version: 1,
					curriculum: curriculum(),
					approvedAt,
				});
			});
			await as(bob, async (tx) => {
				expect(await goalsOf(tx, bob)).toEqual([]);
				expect(await goalsOf(tx, alice)).toEqual([]);
				expect(await activeAreaCount(tx, alice)).toBe(0);
				expect(await currentPlan(tx, alice, g.id)).toBeUndefined();
				expect(await touchDevice(tx, alice, deviceId)).toBe(false);
				expect(await setGoalStatus(tx, alice, g.id, 'ended')).toBeUndefined();
			});
			// Writing a row for another user is refused by the policy's check.
			await expect(
				as(bob, (tx) => Promise.resolve(insertGoal(tx, goalOf(alice, 0)))),
			).rejects.toThrow();
		}));
});
