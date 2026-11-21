import { afterAll, describe, expect, test } from 'bun:test';
import { approvePlan } from '#src/modules/goals/use-cases/approve-plan.ts';
import { createGoal } from '#src/modules/goals/use-cases/create-goal.ts';
import { testUsers } from '../../support/auth.ts';
import { createBody, curriculumFor, database, goalsDeps, live } from './support.ts';

const maybe = live ? describe : describe.skip;
const users = testUsers('goals-lock');
afterAll(() => users.close());

maybe('the combination lock under concurrency', () => {
	test('two creates of 2 areas each, with 1 area active, leave exactly one winner', async () => {
		const userId = Bun.randomUUIDv7();
		const email = users.email();
		await users.owner`insert into "user" (id, name, email) values (${userId}, 'lock test', ${email})`;
		users.track(userId);
		try {
			const deps = goalsDeps(database);
			const signal = AbortSignal.timeout(10_000);
			const first = await createGoal(deps, { userId, body: createBody(1) }, signal);
			expect(first.ok).toBe(true);
			// Each create runs on its own pool connection; both would fit alone (1 + 2 <= 3).
			const results = await Promise.all([
				createGoal(deps, { userId, body: createBody(2) }, signal),
				createGoal(deps, { userId, body: createBody(2) }, signal),
			]);
			expect(results.filter((r) => r.ok)).toHaveLength(1);
			const lost = results.find((r) => !r.ok);
			expect(lost).toMatchObject({ ok: false, error: { code: 'goals.combination_locked' } });
			const rows = await users.owner`select count(*)::int as n from area where user_id = ${userId}`;
			expect(rows[0].n).toBe(3);
		} finally {
			await users.cleanup();
		}
	});

	test('two approvals of one drafting goal leave exactly one winner, the other not_drafting', async () => {
		const userId = Bun.randomUUIDv7();
		await users.owner`insert into "user" (id, name, email) values (${userId}, 'lock test', ${users.email()})`;
		users.track(userId);
		try {
			const deps = goalsDeps(database);
			const signal = AbortSignal.timeout(10_000);
			const made = await createGoal(deps, { userId, body: createBody(1) }, signal);
			if (!made.ok) throw made.error;
			const input = {
				userId,
				goalId: made.value.id,
				body: { curriculum: curriculumFor(made.value) },
			};
			const results = await Promise.all([
				approvePlan(deps, input, signal),
				approvePlan(deps, input, signal),
			]);
			expect(results.filter((r) => r.ok)).toHaveLength(1);
			expect(results.find((r) => !r.ok)).toMatchObject({
				ok: false,
				error: { code: 'goals.not_drafting' },
			});
		} finally {
			await users.cleanup();
		}
	});
});
