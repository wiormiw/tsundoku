import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { inArray } from 'drizzle-orm';
import { outbox } from '@tsundoku/db';
import { ok } from '@tsundoku/lib/result';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import { recomputeGoal } from '#src/modules/progress/use-cases/recompute-goal.ts';
import {
	app,
	createRunningGoal,
	live,
	makeUser,
	never,
	progressDeps,
	removeUsers,
	startPool,
} from '../../support/progress-world.ts';

let pool: WorkerPool;
const keys: string[] = [];
beforeAll(async () => {
	if (live) pool = await startPool();
});
afterAll(async () => {
	if (live) await app.db.delete(outbox).where(inArray(outbox.key, keys));
	await removeUsers();
	await pool?.[Symbol.asyncDispose]();
});

const booked = async (goalId: string) => {
	const rows = await app.db
		.select()
		.from(outbox)
		.where(inArray(outbox.key, [`day-close:${goalId}`]));
	return rows[0];
};

describe.skipIf(!live)('recomputeGoal', () => {
	test("warms the state, tells the user, and books the goal's next local midnight", async () => {
		const userId = await makeUser();
		const { goalId } = await createRunningGoal(userId);
		keys.push(`day-close:${goalId}`, `recompute:${goalId}`);
		const sent: unknown[] = [];
		const { deps, spy } = progressDeps(pool);
		const all = { ...deps, publish: (...args: unknown[]) => sent.push(args), daySpreadS: 120 };
		expect(await recomputeGoal(all, { userId, goalId }, never)).toEqual(ok(undefined));
		expect(spy.tasks).toEqual([{ userId, goalId, today: '2026-11-21' }]);
		expect(sent).toEqual([
			[userId, { type: 'state.updated', v: 1, data: { goalId, lastSeq: expect.any(String) } }],
		]);
		// 2026-11-22 00:00 in Jakarta is 17:00 UTC the day before; spread over at most 120 s.
		const lateMs = (await booked(goalId))!.availableAt.getTime() - Date.parse('2026-11-21T17:00Z');
		expect(lateMs).toBeGreaterThanOrEqual(0);
		expect(lateMs).toBeLessThanOrEqual(120_000);
	});

	test("a goal that is gone, or another user's, does nothing and books nothing", async () => {
		const { goalId } = await createRunningGoal(await makeUser());
		keys.push(`recompute:${goalId}`);
		const { deps, spy } = progressDeps(pool);
		const all = { ...deps, publish: () => expect.unreachable(), daySpreadS: 0 };
		const stranger = { userId: await makeUser(), goalId };
		expect(await recomputeGoal(all, stranger, never)).toEqual(ok(undefined));
		expect(spy.tasks).toEqual([]);
		expect(await booked(goalId)).toBeUndefined();
	});
});
