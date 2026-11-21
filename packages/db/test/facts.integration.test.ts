import { afterAll, describe, expect, test } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { FactIdTaken } from '@tsundoku/lib/errors';
import { ok, type Result } from '@tsundoku/lib/result';
import type { GoalStateView } from '@tsundoku/contracts';
import {
	BunSqlDatabase,
	appendFacts,
	asUser,
	lateFactExists,
	latestSnapshotBefore,
	loadGoalFacts,
	upsertSnapshots,
	user,
	userSeq,
	fact,
	type AppendResult,
	type NewFact,
	type SqlTarget,
	type Tx,
} from '@tsundoku/db';
import { withRollback } from '@tsundoku/db/testing';
import { appUrl, isReachable, testOptions } from './support.ts';

// The app login, not the owner: the policies must hold for the role the API really connects as.
const app = new BunSqlDatabase(testOptions({ url: appUrl, poolMax: 4 }));
const control = new BunSqlDatabase(testOptions({ url: appUrl }));
afterAll(async () => {
	await control[Symbol.asyncDispose]();
	await app[Symbol.asyncDispose]();
});

const live = await isReachable();
const migrated =
	live &&
	((await app.sql.unsafe(`SELECT to_regclass('public.fact') AS t`))[0]?.t as unknown) != null;

const signal = new AbortController().signal;
const goal = Bun.randomUUIDv7();
const otherGoal = Bun.randomUUIDv7();

const logged = (goalId: string, occurredAt: string): NewFact => ({
	id: Bun.randomUUIDv7(),
	goalId,
	type: 'activity.logged',
	v: 1,
	occurredAt,
	data: { activityId: Bun.randomUUIDv7(), amount: 5 },
});

const newUser = async (tx: Tx): Promise<string> => {
	const id = Bun.randomUUIDv7();
	await tx.insert(user).values({ id, name: 'u', email: `${id}@example.test` });
	return id;
};

const as = (target: SqlTarget, userId: string) => {
	return <T>(work: (tx: Tx) => Promise<T>): Promise<T> =>
		asUser(target, { userId, signal, operation: 'facts.test' }, async (t) =>
			ok(await work(t)),
		).then((r) => {
			if (!r.ok) throw new Error('unexpected err');
			return r.value;
		});
};

const appended = async (run: Promise<Result<AppendResult, FactIdTaken>>): Promise<AppendResult> => {
	const r = await run;
	if (!r.ok) throw r.error;
	return r.value;
};

const emptyState = (lastSeq: string): GoalStateView => ({
	phase: 'running',
	today: '2026-03-02',
	endDate: '2026-03-31',
	activeDaysUsed: 0,
	activeDaysTotal: 30,
	days: [],
	required: [],
	offlineToday: false,
	markedOffline: [],
	debt: [],
	areas: [],
	allowance: [],
	bankruptcies: [],
	lastSeq,
	carry: {
		rulesKey: 'test',
		startDate: '2026-03-01',
		timezone: 'Asia/Jakarta',
		rangeActiveDays: 30,
		offlinePerMonthCap: null,
		plans: [],
		pendingMarks: [],
		pendingRatings: [],
		debt: [],
		areas: [],
		activeDaysUsed: 0,
		offlineUsed: 0,
		skippedUsed: 0,
		prolongedDays: 0,
		retrospectiveDays: 0,
		monthUsage: [],
		lastClosedDate: '2026-03-01',
		lastSeq,
	},
});

describe.skipIf(!migrated)('facts', () => {
	test('appends get consecutive seqs, and a known id is skipped and reported', async () => {
		await withRollback(app.db, async (tx) => {
			const alice = await newUser(tx);
			const run = as({ db: tx, control: control.db }, alice);
			const facts = [
				logged(goal, '2026-03-01T01:00:00Z'),
				logged(goal, '2026-03-01T02:00:00Z'),
				logged(goal, '2026-03-01T03:00:00Z'),
			];
			const first = await appended(run((t) => appendFacts(t, alice, facts)));
			expect(first.appended.map((a) => a.seq)).toEqual(['1', '2', '3']);
			expect(first.duplicates).toEqual([]);

			const fresh = logged(goal, '2026-03-01T04:00:00Z');
			const again = await appended(
				run((t) => appendFacts(t, alice, [facts[0]!, fresh, facts[0]!])),
			);
			expect(again.duplicates).toEqual([facts[0]!.id, facts[0]!.id]);
			expect(again.appended).toEqual([{ id: fresh.id, seq: '4' }]);
			const all = await run((t) => loadGoalFacts(t, alice, goal));
			expect(all).toHaveLength(4);
		});
	});

	test('loadGoalFacts returns one goal in fold order, from an instant, and nothing for another user', async () => {
		await withRollback(app.db, async (tx) => {
			const alice = await newUser(tx);
			const bob = await newUser(tx);
			const target = { db: tx, control: control.db };
			const late = logged(goal, '2026-03-01T01:00:00Z'); // seq 3 but earliest in time
			const a = logged(goal, '2026-03-02T01:00:00Z');
			const b = logged(goal, '2026-03-02T01:00:00Z');
			const elsewhere = logged(otherGoal, '2026-03-01T00:00:00Z');
			await as(target, alice)((t) => appendFacts(t, alice, [a, b, elsewhere, late]));
			const mine = await as(target, alice)((t) => loadGoalFacts(t, alice, goal));
			expect(mine.map((f) => f.id)).toEqual([late.id, a.id, b.id]);
			expect(mine.map((f) => f.seq)).toEqual(['4', '1', '2']);
			const from = await as(
				target,
				alice,
			)((t) => loadGoalFacts(t, alice, goal, '2026-03-02T00:00:00Z'));
			expect(from.map((f) => f.id)).toEqual([a.id, b.id]);
			const theirs = await as(target, bob)((t) => loadGoalFacts(t, alice, goal));
			expect(theirs).toEqual([]);
		});
	});

	test('lateFactExists sees a fact before the instant that arrived after the seq', async () => {
		await withRollback(app.db, async (tx) => {
			const alice = await newUser(tx);
			const run = as({ db: tx, control: control.db }, alice);
			await run((t) =>
				appendFacts(t, alice, [
					logged(goal, '2026-03-02T01:00:00Z'),
					logged(goal, '2026-03-01T01:00:00Z'),
				]),
			);
			const check = (before: string, seq: string) =>
				run((t) => lateFactExists(t, alice, goal, before, seq));
			expect(await check('2026-03-02T00:00:00Z', '1')).toBe(true);
			expect(await check('2026-03-02T00:00:00Z', '2')).toBe(false);
			expect(await check('2026-03-01T00:00:00Z', '0')).toBe(false);
		});
	});

	test('snapshots: latest before a date, replaced on upsert, validated on read, owner only', async () => {
		await withRollback(app.db, async (tx) => {
			const alice = await newUser(tx);
			const bob = await newUser(tx);
			const target = { db: tx, control: control.db };
			const run = as(target, alice);
			const row = (date: string, lastSeq: string) => ({
				goalId: goal,
				userId: alice,
				date,
				lastSeq,
				state: emptyState(lastSeq),
			});
			await run((t) =>
				upsertSnapshots(t, [
					row('2026-03-01', '5'),
					row('2026-03-03', '7'),
					row('2026-03-05', '9'),
				]),
			);
			await run((t) => upsertSnapshots(t, [row('2026-03-03', '8')]));
			const before = await run((t) => latestSnapshotBefore(t, goal, '2026-03-05'));
			expect(before?.date).toBe('2026-03-03');
			expect(before?.lastSeq).toBe('8');
			expect(before?.state.carry.lastClosedDate).toBe('2026-03-01');
			expect(await run((t) => latestSnapshotBefore(t, goal, '2026-03-01'))).toBeUndefined();
			expect(await as(target, bob)((t) => latestSnapshotBefore(t, goal, '2026-04-01'))).toBe(
				undefined,
			);
		});
	});

	test('concurrent appends for one user get unique, gapless seqs', async () => {
		const userId = Bun.randomUUIDv7();
		await app.db.insert(user).values({ id: userId, name: 'race', email: `${userId}@example.test` });
		try {
			const run = as({ db: app.db, control: control.db }, userId);
			const append = (n: number) =>
				appended(
					run((t) =>
						appendFacts(
							t,
							userId,
							Array.from({ length: n }, (_, i) => logged(goal, `2026-03-01T0${i}:00:00Z`)),
						),
					),
				);
			const results = await Promise.all([append(4), append(3), append(5), append(2)]);
			const seqs = results
				.flatMap((r) => r.appended.map((a) => Number(a.seq)))
				.toSorted((a, b) => a - b);
			expect(seqs).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
		} finally {
			// The user's rows go with it (cascade).
			await app.db.delete(user).where(eq(user.id, userId));
		}
	});

	test('concurrent appends of the same id: one writes it, the other sees a duplicate', async () => {
		const userId = Bun.randomUUIDv7();
		await app.db.insert(user).values({ id: userId, name: 'same', email: `${userId}@example.test` });
		try {
			const run = as({ db: app.db, control: control.db }, userId);
			const shared = logged(goal, '2026-03-01T01:00:00Z');
			const append = () => appended(run((t) => appendFacts(t, userId, [shared])));
			const results = await Promise.all([append(), append()]);
			expect(results.flatMap((r) => r.appended)).toEqual([{ id: shared.id, seq: '1' }]);
			expect(results.flatMap((r) => r.duplicates)).toEqual([shared.id]);
		} finally {
			await app.db.delete(user).where(eq(user.id, userId));
		}
	});

	test('an id another user owns is refused whole: err, no bump, the owner untouched', async () => {
		const alice = Bun.randomUUIDv7();
		const bob = Bun.randomUUIDv7();
		await app.db.insert(user).values([
			{ id: alice, name: 'a', email: `${alice}@example.test` },
			{ id: bob, name: 'b', email: `${bob}@example.test` },
		]);
		try {
			const target = { db: app.db, control: control.db };
			const owned = logged(goal, '2026-03-01T01:00:00Z');
			await appended(as(target, alice)((t) => appendFacts(t, alice, [owned])));
			// asUser rolls back on err, taking the bump with it.
			const refused = await asUser(target, { userId: bob, signal, operation: 'facts.taken' }, (t) =>
				appendFacts(t, bob, [logged(otherGoal, '2026-03-01T02:00:00Z'), owned]),
			);
			expect(!refused.ok && refused.error).toBeInstanceOf(FactIdTaken);
			expect(!refused.ok && refused.error.details).toEqual({ ids: [owned.id] });
			const own = await as(target, alice)((t) => t.select().from(fact));
			expect(own.map((f) => [f.id, String(f.seq)])).toEqual([[owned.id, '1']]);
			const bobSeq = await as(target, bob)((t) => t.select().from(userSeq));
			expect(bobSeq).toEqual([]);
			// Bob's next append starts at 1: nothing was skipped.
			const next = await appended(
				as(target, bob)((t) => appendFacts(t, bob, [logged(goal, '2026-03-01T03:00:00Z')])),
			);
			expect(next.appended.map((a) => a.seq)).toEqual(['1']);
		} finally {
			await app.db.delete(user).where(inArray(user.id, [alice, bob]));
		}
	});
});
