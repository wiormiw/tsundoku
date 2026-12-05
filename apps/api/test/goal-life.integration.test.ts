import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { activeAreaCount, appendFacts, asUser, currentPlan, goalsOf } from '@tsundoku/db';
import type { Curriculum } from '@tsundoku/contracts';
import { ok } from '@tsundoku/lib/result';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import { endGoal } from '#src/modules/goals/use-cases/end-goal.ts';
import { prolongGoal } from '#src/modules/goals/use-cases/prolong-goal.ts';
import { revisePlan } from '#src/modules/goals/use-cases/revise-plan.ts';
import { getRetrospective } from '#src/modules/progress/use-cases/get-retrospective.ts';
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
	stateLoader,
} from './support/progress-world.ts';
import { goalsDeps } from './modules/goals/support.ts';

let pool: WorkerPool;
beforeAll(async () => {
	if (live) pool = await startPool();
});
afterAll(async () => {
	await removeUsers();
	await pool?.[Symbol.asyncDispose]();
});

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? 'ok' : r.error?.code);

describe.skipIf(!live)('a goal from its plan to its end', () => {
	test('no early exit; retrospective, prolonged, running again, ended, areas free', async () => {
		const userId = await makeUser();
		const { goalId, activityId } = await createRunningGoal(userId);
		const input = { userId, goalId };
		const { deps: progress, clock } = progressDeps(pool);
		const deps = { ...goalsDeps(app), clock, loadState: stateLoader(progress) };
		const read = <T>(work: (tx: Parameters<typeof activeAreaCount>[0]) => Promise<T>) =>
			asUser(app, { userId, signal: never, operation: 'test' }, async (tx) => ok(await work(tx)));
		const status = async () => (await read((tx) => goalsOf(tx, userId))).value[0]?.status;
		const recompute = () =>
			recomputeGoal({ ...progress, publish: () => {}, daySpreadS: 0 }, input, never);

		expect(code(await endGoal(deps, input, never))).toBe('goals.not_in_retrospective');
		const plan = (await read((tx) => currentPlan(tx, userId, goalId))).value!.curriculum;
		const longer = (days: number): Curriculum => ({
			areas: plan.areas.map((a) => ({
				...a,
				milestones: [
					...a.milestones,
					{
						...a.milestones[0]!,
						id: Bun.randomUUIDv7(),
						days,
						activities: a.milestones[0]!.activities.map((x) => ({ ...x, id: Bun.randomUUIDv7() })),
					},
				],
			})),
		});
		// One activity remains; adding one changes more than 30 % of that.
		const revised = await revisePlan(deps, { ...input, body: { curriculum: longer(7) } }, never);
		expect(revised).toMatchObject({ ok: false });
		expect(JSON.stringify(!revised.ok && revised.error.details)).toContain('revision.too_large');

		await read((tx) =>
			appendFacts(tx, userId, [
				{
					id: Bun.randomUUIDv7(),
					goalId,
					type: 'activity.logged',
					v: 1,
					occurredAt: '2026-11-22T03:00:00Z',
					data: { activityId, amount: 10 },
				},
			]),
		);
		// Nothing more is logged, and 60 days go by: the 30 active days are used up.
		clock.advance({ hours: 60 * 24 });
		await recompute();
		expect(await status()).toBe('retrospective');
		const retro = await getRetrospective(progress, input, never);
		expect(retro).toMatchObject({
			ok: true,
			value: {
				phase: 'retrospective',
				activeDaysUsed: 30,
				days: { met: 1 },
				activities: [{ activityId, name: 'Practise', unit: 'minutes', amount: 10, days: 1 }],
			},
		});

		const body = { extraActiveDays: 7 };
		expect(code(await prolongGoal(deps, { ...input, body }, never))).toBe(
			'goals.invalid_curriculum',
		);
		const prolonged = { ...input, body: { ...body, curriculum: longer(7) } };
		expect(code(await prolongGoal(deps, prolonged, never))).toBe('ok');
		expect(code(await prolongGoal(deps, prolonged, never))).toBe('goals.already_decided');
		expect(code(await endGoal(deps, input, never))).toBe('goals.already_decided');

		clock.advance({ hours: 24 });
		await recompute();
		expect(await status()).toBe('running');

		clock.advance({ hours: 60 * 24 });
		expect(code(await endGoal(deps, input, never))).toBe('ok');
		expect(await status()).toBe('ended');
		expect((await read((tx) => activeAreaCount(tx, userId))).value).toBe(0);
		// A recompute that was already queued does not open it again.
		await recompute();
		expect(await status()).toBe('ended');
	}, 30_000);
});
