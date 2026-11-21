import { afterAll, describe, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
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
import { DEFAULT_RULES, foldGoal } from '@tsundoku/engines';
import { GoalNotFound } from '@tsundoku/lib/errors';
import { ok } from '@tsundoku/lib/result';
import { foldForUser } from '#src/workers/fold-task.ts';
import { scenarioFacts } from '../support/fold-world.ts';
import {
	isMigrated,
	isPostgresReachable,
	openDatabase,
	ownerDatabaseUrl,
} from '../support/infra.ts';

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
		inline: (today: string) => Promise<ReturnType<typeof foldGoal>>;
		append: (facts: NewFact[]) => Promise<void>;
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
				foldForUser(
					{ target, rules: DEFAULT_RULES, snapshotSteps },
					{ userId, goalId, today },
					never,
				),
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
				foldGoal({
					facts: await as((t) => loadGoalFacts(t, userId, goalId)),
					today,
					rules: DEFAULT_RULES,
				}),
			append,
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

	test('a goal the user does not have is not found, and nothing is written', async () => {
		await inWorld(async (w) => {
			const result = await foldForUser(
				{ target: w.target, rules: DEFAULT_RULES, snapshotSteps: 8 },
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
				{ target: w.target, rules: DEFAULT_RULES, snapshotSteps: 8 },
				{ userId: other, goalId: w.goalId, today: '2026-03-06' },
				never,
			);
			expect(!result.ok && result.error).toBeInstanceOf(GoalNotFound);
			expect(await w.snapshotDates()).toEqual([]);
		});
	});
});
