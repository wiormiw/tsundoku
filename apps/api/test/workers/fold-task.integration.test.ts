import { afterAll, describe, expect, test } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import {
	appendFacts,
	asUser,
	goalSnapshot,
	loadGoalFacts,
	user,
	type NewFact,
	type SqlTarget,
	type Tx,
} from '@tsundoku/db';
import { withRollback } from '@tsundoku/db/testing';
import type { GoalStateView } from '@tsundoku/contracts';
import { engine } from '../support/engine.ts';
import { GoalNotFound } from '@tsundoku/lib/errors';
import { ok } from '@tsundoku/lib/result';
import { foldForUser } from '#src/workers/fold-task.ts';
import { scenarioFacts, seedGoals, type SeededGoal } from '../support/fold-world.ts';
import {
	isMigrated,
	appDatabaseUrl,
	isPostgresReachable,
	openDatabase,
	ownerDatabaseUrl,
} from '../support/infra.ts';

/** The worker's deps at the default rules: the engine, no overrides, and the key it gives them. */
const base = { engine, rules: {}, rulesKey: engine.rulesKey({}) };

const live = (await isPostgresReachable()) && (await isMigrated(ownerDatabaseUrl));
const app = openDatabase();
const never = new AbortController().signal;
afterAll(() => app[Symbol.asyncDispose]());

/** A user with the scenario's facts, in a transaction that is rolled back at the end. */
async function inWorld(
	work: (world: {
		userId: string;
		goalId: string;
		target: SqlTarget;
		fold: (today: string, snapshotSteps?: number) => ReturnType<typeof foldForUser>;
		snapshotDates: () => Promise<string[]>;
		inline: (today: string) => Promise<GoalStateView>;
		append: (facts: NewFact[]) => Promise<void>;
		corrupt: (date: string) => Promise<void>;
	}) => Promise<void>,
) {
	await withRollback(app.db, async (tx) => {
		const userId = Bun.randomUUIDv7();
		const goalId = Bun.randomUUIDv7();
		await tx.insert(user).values({ id: userId, name: 'u', email: `${userId}@example.test` });
		const target: SqlTarget = { db: tx, control: app.control };
		const as = async <T>(fn: (t: Tx) => Promise<T>): Promise<T> => {
			const result = await asUser(target, { userId, signal: never, operation: 'test' }, async (t) =>
				ok(await fn(t)),
			);
			if (!result.ok) throw new Error('unreachable: the work never returns err');
			return result.value;
		};
		const append = async (facts: NewFact[]) => {
			const result = await as((t) => appendFacts(t, userId, facts));
			if (!result.ok) throw result.error;
		};
		await append(scenarioFacts(goalId));
		await work({
			userId,
			goalId,
			target,
			fold: (today, snapshotSteps = 8) =>
				foldForUser({ ...base, target, snapshotSteps }, { userId, goalId, today }, never),
			snapshotDates: () =>
				as(async (t) =>
					(
						await t
							.select()
							.from(goalSnapshot)
							.where(eq(goalSnapshot.goalId, goalId))
							.orderBy(goalSnapshot.date)
					).map((r) => r.date),
				),
			inline: async (today) =>
				engine.fold({
					facts: await as((t) => loadGoalFacts(t, userId, goalId)),
					today,
					rules: {},
					keepClosed: 0,
				}).state,
			append,
			// A snapshot whose carry lost its rulesKey: valid JSON, no longer a GoalStateView.
			corrupt: (date) =>
				as(async (t) => {
					await t.execute(
						sql`update goal_snapshot set state = state #- '{carry,rulesKey}' where goal_id = ${goalId} and date = ${date}`,
					);
				}),
		});
	});
}

const mustFold = async (run: ReturnType<typeof foldForUser>) => {
	const result = await run;
	if (!result.ok) throw result.error;
	return result.value;
};

const lateLog = (goalId: string): NewFact => ({
	id: Bun.randomUUIDv7(),
	goalId,
	type: 'activity.logged',
	v: 1,
	// 17:00 local (Asia/Jakarta) on 2026-03-03, synced long after.
	occurredAt: '2026-03-03T10:00:00Z',
	data: { activityId: '00000000-0000-4000-8000-0000000000b1', amount: 10 },
});

describe.skipIf(!live)('foldForUser', () => {
	test('writes a snapshot per closed day and resumes from the latest one', async () => {
		await inWorld(async (w) => {
			const first = await mustFold(w.fold('2026-03-04'));
			expect(first.summary.closedDays).toBe(2);
			expect(first.factCount).toBe(4);
			expect(await w.snapshotDates()).toEqual(['2026-03-02', '2026-03-03']);

			const second = await mustFold(w.fold('2026-03-06'));
			// Only the facts from 2026-03-04 on were loaded (none), and two more days closed.
			expect(second.summary.closedDays).toBe(2);
			expect(second.factCount).toBe(0);
			expect(await w.snapshotDates()).toEqual([
				'2026-03-02',
				'2026-03-03',
				'2026-03-04',
				'2026-03-05',
			]);
			const expected = await w.inline('2026-03-06');
			expect(second.summary).toMatchObject({
				phase: expected.phase,
				endDate: expected.endDate,
				required: expected.required,
				lastSeq: expected.lastSeq,
			});
			// Folding the same day again closes nothing.
			expect((await mustFold(w.fold('2026-03-06'))).summary.closedDays).toBe(0);
		});
	});

	test('a late fact on a closed day steps back to a snapshot it does not touch', async () => {
		await inWorld(async (w) => {
			await mustFold(w.fold('2026-03-06'));
			await w.append([lateLog(w.goalId)]);
			const run = await mustFold(w.fold('2026-03-07'));
			const expected = await w.inline('2026-03-07');
			// Back to 2026-03-02's snapshot: 03-03 to 03-06 are folded again.
			expect(run.summary.closedDays).toBe(4);
			expect(run.summary).toMatchObject({
				required: expected.required,
				lastSeq: expected.lastSeq,
				endDate: expected.endDate,
			});
			// The stale snapshots were replaced: resuming from the newest now sees no late fact.
			const again = await mustFold(w.fold('2026-03-08'));
			expect(again.summary.closedDays).toBe(1);
			expect(again.factCount).toBe(0);
			expect(again.summary.required).toEqual((await w.inline('2026-03-08')).required);
		});
	});

	test('past the step limit it folds from scratch and still gets the full fold', async () => {
		await inWorld(async (w) => {
			await mustFold(w.fold('2026-03-06'));
			await w.append([lateLog(w.goalId)]);
			const run = await mustFold(w.fold('2026-03-07', 1));
			const expected = await w.inline('2026-03-07');
			expect(run.factCount).toBe(5);
			expect(run.summary.closedDays).toBe(expected.days.length);
			expect(run.summary.required).toEqual(expected.required);
		});
	});

	test('a snapshot computed under other rules is not resumed from', async () => {
		await inWorld(async (w) => {
			await mustFold(w.fold('2026-03-04'));
			const changed = { escalationStep: 0.2 };
			const run = await mustFold(
				foldForUser(
					{
						...base,
						target: w.target,
						rules: changed,
						rulesKey: engine.rulesKey(changed),
						snapshotSteps: 8,
					},
					{ userId: w.userId, goalId: w.goalId, today: '2026-03-06' },
					never,
				),
			);
			// From scratch: every fact reloaded and every closed day folded again.
			expect(run.factCount).toBe(4);
			expect(run.summary.closedDays).toBe(4);
		});
	});

	test('a snapshot that does not parse is skipped as stale, logged once, and the fold succeeds', async () => {
		await inWorld(async (w) => {
			await mustFold(w.fold('2026-03-04'));
			await w.corrupt('2026-03-03');
			const unreadable: Array<{ goalId: string; date: string }> = [];
			const run = await mustFold(
				foldForUser(
					{
						target: w.target,
						...base,
						snapshotSteps: 8,
						onUnreadableSnapshot: (found) => unreadable.push(found),
					},
					{ userId: w.userId, goalId: w.goalId, today: '2026-03-06' },
					never,
				),
			);
			expect(unreadable).toEqual([{ goalId: w.goalId, date: '2026-03-03' }]);
			// Resumed from 2026-03-02's snapshot: 03-03 to 03-05 folded again, and written whole.
			expect(run.summary.closedDays).toBe(3);
			expect(run.summary.required).toEqual((await w.inline('2026-03-06')).required);
			expect(await w.snapshotDates()).toEqual([
				'2026-03-02',
				'2026-03-03',
				'2026-03-04',
				'2026-03-05',
			]);
		});
	});

	test('with every snapshot unreadable the fold starts from scratch', async () => {
		await inWorld(async (w) => {
			await mustFold(w.fold('2026-03-04'));
			await w.corrupt('2026-03-02');
			await w.corrupt('2026-03-03');
			const run = await mustFold(w.fold('2026-03-06'));
			expect(run.factCount).toBe(4);
			expect(run.summary.closedDays).toBe(4);
		});
	});

	test('the summary is the state view without its carry', async () => {
		await inWorld(async (w) => {
			const run = await mustFold(w.fold('2026-03-06'));
			const expected = await w.inline('2026-03-06');
			expect(run.summary).not.toHaveProperty('carry');
			expect(run.summary).toMatchObject({
				days: expected.days,
				debt: expected.debt,
				allowance: expected.allowance,
				areas: expected.areas,
				bankruptcies: expected.bankruptcies,
				activeDaysUsed: expected.activeDaysUsed,
				activeDaysTotal: expected.activeDaysTotal,
			});
		});
	});

	test('a goal the user does not have is not found, and nothing is written', async () => {
		await inWorld(async (w) => {
			const result = await foldForUser(
				{ ...base, target: w.target, snapshotSteps: 8 },
				{ userId: w.userId, goalId: Bun.randomUUIDv7(), today: '2026-03-06' },
				never,
			);
			expect(!result.ok && result.error).toBeInstanceOf(GoalNotFound);
			expect(await w.snapshotDates()).toEqual([]);
		});
	});

	test('another user cannot fold the goal', async () => {
		await inWorld(async (w) => {
			const other = Bun.randomUUIDv7();
			await w.target.db
				.insert(user)
				.values({ id: other, name: 'o', email: `${other}@example.test` });
			const result = await foldForUser(
				{ ...base, target: w.target, snapshotSteps: 8 },
				{ userId: other, goalId: w.goalId, today: '2026-03-06' },
				never,
			);
			expect(!result.ok && result.error).toBeInstanceOf(GoalNotFound);
			expect(await w.snapshotDates()).toEqual([]);
		});
	});
});

describe.skipIf(!live)('foldForUser against a fact that commits mid-fold', () => {
	const owner = openDatabase(ownerDatabaseUrl, 2);
	afterAll(() => owner[Symbol.asyncDispose]());

	test('a fact committing mid-fold does not break the fold or the next one', async () => {
		const seeded = await seedGoals(owner, app, 1);
		const [{ userId, goalId }] = seeded.goals as [SeededGoal];
		try {
			const target: SqlTarget = { db: app.db, control: app.control };
			const fold = (today: string, afterStalenessProbe?: (tx: Tx) => Promise<void>) =>
				foldForUser(
					{
						target,
						...base,
						snapshotSteps: 8,
						...(afterStalenessProbe && { afterStalenessProbe }),
					},
					{ userId, goalId, today },
					never,
				);
			await mustFold(fold('2026-03-06'));
			let landed = false;
			let isolation = '';
			const result = await fold('2026-03-07', async (tx) => {
				const shown = await tx.execute<{ transaction_isolation: string }>(
					sql`show transaction_isolation`,
				);
				isolation = shown[0]?.transaction_isolation ?? '';
				// The probe has found the snapshot fresh; now a late fact for a closed day commits.
				const appended = await asUser(app, { userId, signal: never, operation: 'test' }, (t) =>
					appendFacts(t, userId, [lateLog(goalId)]),
				);
				if (!appended.ok) throw appended.error;
				landed = true;
			});
			expect(landed).toBe(true);
			// Read committed under the goal's advisory lock (repeatable read would take its snapshot
			// before the lock is won). The fact landed before the resume instant, so the load skips
			// it and the next fold, below, finds the new snapshots stale.
			expect(isolation).toBe('read committed');
			expect(result.ok).toBe(true);
			// The next fold sees the fact, finds the snapshots stale and agrees with a full fold.
			const next = await mustFold(fold('2026-03-08'));
			const facts = await asUser(app, { userId, signal: never, operation: 'test' }, async (t) =>
				ok(await loadGoalFacts(t, userId, goalId)),
			);
			if (!facts.ok) throw new Error('unreachable');
			const expected = engine.fold({
				facts: facts.value,
				today: '2026-03-08',
				rules: {},
				keepClosed: 0,
			}).state;
			expect(next.summary.required).toEqual(expected.required);
			expect(next.summary.lastSeq).toBe(expected.lastSeq);
		} finally {
			await seeded.cleanup();
		}
	});

	test('a late fact and a newer fact committing after the probe do not leave snapshots wrong forever', async () => {
		const seeded = await seedGoals(owner, app, 1);
		const [{ userId, goalId }] = seeded.goals as [SeededGoal];
		try {
			const target: SqlTarget = { db: app.db, control: app.control };
			const fold = (today: string, afterStalenessProbe?: (tx: Tx) => Promise<void>) =>
				foldForUser(
					{
						target,
						...base,
						snapshotSteps: 8,
						...(afterStalenessProbe && { afterStalenessProbe }),
					},
					{ userId, goalId, today },
					never,
				);
			const commit = async (f: NewFact) => {
				const appended = await asUser(app, { userId, signal: never, operation: 'test' }, (t) =>
					appendFacts(t, userId, [f]),
				);
				if (!appended.ok) throw appended.error;
			};
			await mustFold(fold('2026-03-06'));
			// M is on a day after the newest snapshot's (2026-03-05); L, committed first, before it.
			const newer: NewFact = {
				...lateLog(goalId),
				id: Bun.randomUUIDv7(),
				occurredAt: '2026-03-06T05:00:00Z',
			};
			let calls = 0;
			const raced = await mustFold(
				fold('2026-03-07', async () => {
					if (calls++ > 0) return;
					await commit(lateLog(goalId));
					await commit(newer);
				}),
			);
			const facts = await asUser(app, { userId, signal: never, operation: 'test' }, async (t) =>
				ok(await loadGoalFacts(t, userId, goalId)),
			);
			if (!facts.ok) throw new Error('unreachable');
			// Every closed day, so each stored snapshot can be found among them.
			const { state: expected, closed } = engine.fold({
				facts: facts.value,
				today: '2026-03-07',
				rules: {},
				keepClosed: 10_000,
			});
			const { closedDays: _closed, ...view } = raced.summary;
			const { carry: _carry, ...want } = expected;
			expect(view).toEqual(want);
			// Every stored snapshot is what a full fold wrote for that day.
			const stored = await asUser(app, { userId, signal: never, operation: 'test' }, async (t) =>
				ok(await t.select().from(goalSnapshot).where(eq(goalSnapshot.goalId, goalId))),
			);
			if (!stored.ok) throw new Error('unreachable');
			expect(stored.value.length).toBe(closed.length);
			for (const row of stored.value) {
				const full = closed.find((c) => c.carry.lastClosedDate === row.date);
				expect(row.state).toEqual(JSON.parse(JSON.stringify(full)));
				expect(String(row.lastSeq)).toBe(full!.carry.lastSeq);
			}
		} finally {
			await seeded.cleanup();
		}
	});
});

describe.skipIf(!live)('foldForUser run twice at once on one goal', () => {
	const owner = openDatabase(ownerDatabaseUrl, 2);
	const pool = openDatabase(appDatabaseUrl, 6);
	afterAll(async () => {
		await owner[Symbol.asyncDispose]();
		await pool[Symbol.asyncDispose]();
	});

	test('both cold folds succeed (no 40001) and agree with a full fold', async () => {
		const seeded = await seedGoals(owner, app, 1);
		const [{ userId, goalId }] = seeded.goals as [SeededGoal];
		try {
			const target: SqlTarget = { db: pool.db, control: pool.control };
			const today = '2026-05-31'; // 90 days after the goal's start
			const runs = await Promise.all(
				[0, 1, 2, 3].map(() =>
					foldForUser({ ...base, target, snapshotSteps: 8 }, { userId, goalId, today }, never),
				),
			);
			for (const run of runs) expect(run.ok).toBe(true);
			const facts = await asUser(app, { userId, signal: never, operation: 'test' }, async (t) =>
				ok(await loadGoalFacts(t, userId, goalId)),
			);
			if (!facts.ok) throw new Error('unreachable');
			const expected = engine.fold({ facts: facts.value, today, rules: {}, keepClosed: 0 }).state;
			expect(expected.days.length).toBeGreaterThan(60);
			for (const run of runs) {
				if (!run.ok) continue;
				const { closedDays: _closed, ...view } = run.value.summary;
				const { carry: _carry, ...want } = expected;
				expect(view).toEqual(want);
			}
			// A cold fold of 90 days keeps only the snapshots a step back can reach: the newest 8.
			const stored = await asUser(app, { userId, signal: never, operation: 'test' }, async (t) =>
				ok(await t.select().from(goalSnapshot).where(eq(goalSnapshot.goalId, goalId))),
			);
			if (!stored.ok) throw new Error('unreachable');
			expect(stored.value.map((r) => r.date).sort()).toEqual(
				expected.days.slice(-8).map((d) => d.date),
			);
		} finally {
			await seeded.cleanup();
		}
	});
});
