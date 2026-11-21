import { afterAll, describe, expect, test } from 'bun:test';
import { appendFacts, asUser, lockUserLog, setGoalStatus } from '@tsundoku/db';
import { ok } from '@tsundoku/lib/result';
import { pushFacts } from '#src/modules/journal/use-cases/push-facts.ts';
import { registerDevice } from '#src/modules/journal/use-cases/register-device.ts';
import { testUsers } from '../../support/auth.ts';
import { database, device, journalDeps, live, logged, seedGoal } from './support.ts';

const maybe = live ? describe : describe.skip;
const users = testUsers('journal-lock');
afterAll(() => users.close());

/** A committed user with a running goal and a registered device, on the app's own pool. */
async function world() {
	const userId = Bun.randomUUIDv7();
	await users.owner`insert into "user" (id, name, email) values (${userId}, 'lock', ${users.email()})`;
	const signal = AbortSignal.timeout(10_000);
	const made = await asUser(database, { userId, signal, operation: 'test.seed' }, async (tx) =>
		ok(await seedGoal(tx, userId)),
	);
	const goal = made.value;
	const dev = device();
	const deps = journalDeps(database);
	const reg = await registerDevice(deps, { userId, body: dev }, signal);
	if (!reg.ok) throw reg.error;
	return { userId, goal, dev, deps, signal };
}

maybe('pushing the same new fact from two connections', () => {
	test('one is stored and the other a duplicate', async () => {
		const { userId, goal, dev, deps, signal } = await world();
		try {
			const fact = logged(goal);
			const input = { userId, body: { deviceId: dev.id, facts: [fact] } };
			const results = await Promise.all([
				pushFacts(deps, input, signal),
				pushFacts(deps, input, signal),
			]);
			const outcomes = results.map((r) => {
				if (!r.ok) throw r.error;
				return r.value.results[0]!.outcome;
			});
			expect(outcomes.toSorted()).toEqual(['duplicate', 'stored']);
			const rows = await users.owner`select count(*)::int as n from fact where user_id = ${userId}`;
			expect(rows[0].n).toBe(1);
		} finally {
			await users.cleanup();
		}
	});

	test('the goal leaving running in between does not turn the loser into a rejection', async () => {
		const { userId, goal, dev, deps, signal } = await world();
		try {
			const fact = logged(goal);
			let release!: () => void;
			const gate = new Promise<void>((resolve) => (release = resolve));
			let appended!: () => void;
			const holding = new Promise<void>((resolve) => (appended = resolve));
			// The winner: holds the user's log lock with the fact appended, not yet committed.
			const winner = asUser(database, { userId, signal, operation: 'test.winner' }, async (tx) => {
				await lockUserLog(tx, userId);
				const done = await appendFacts(tx, userId, [fact as never]);
				if (!done.ok) throw done.error;
				appended();
				await gate;
				return ok(undefined);
			});
			await holding;
			// The goal ends its run while the winner is uncommitted, so the fact no longer passes the rules.
			await asUser(database, { userId, signal, operation: 'test.retro' }, async (tx) => {
				await setGoalStatus(tx, userId, goal.goalId, 'retrospective');
				return ok(undefined);
			});
			const loser = pushFacts(deps, { userId, body: { deviceId: dev.id, facts: [fact] } }, signal);
			await Bun.sleep(300);
			release();
			await winner;
			const result = await loser;
			if (!result.ok) throw result.error;
			expect(result.value.results).toEqual([{ id: fact.id, outcome: 'duplicate' }]);
		} finally {
			await users.cleanup();
		}
	});
});
