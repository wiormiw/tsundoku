import { describe, expect, test } from 'bun:test';
import { loadGoalFacts } from '@tsundoku/db';
import { pushFacts } from '#src/modules/journal/use-cases/push-facts.ts';
import { registerDevice } from '#src/modules/journal/use-cases/register-device.ts';
import {
	device,
	inRollback,
	insertUser,
	live,
	logged,
	marked,
	seedGoal,
	takenId,
} from './support.ts';

const maybe = live ? describe : describe.skip;
const signal = () => AbortSignal.timeout(5000);

maybe('journal use cases', () => {
	test('registering a device twice is one device, renamed', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			const body = device();
			const first = await registerDevice(deps, { userId, body }, signal());
			const again = await registerDevice(
				deps,
				{ userId, body: { ...body, name: 'Renamed' } },
				signal(),
			);
			if (!first.ok || !again.ok) throw new Error('register failed');
			expect(again.value).toMatchObject({ id: body.id, name: 'Renamed', platform: 'android' });
		});
	});

	test('a mixed batch answers each fact exactly and stores only the stored ones', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			const dev = device();
			await registerDevice(deps, { userId, body: dev }, signal());
			const goal = await seedGoal(tx, userId);
			const drafting = await seedGoal(tx, userId, 'drafting');
			const stranger = await seedGoal(tx, await insertUser(tx));
			const ok1 = logged(goal);
			const dup = logged(goal);
			const first = await pushFacts(
				deps,
				{ userId, body: { deviceId: dev.id, facts: [dup] } },
				signal(),
			);
			if (!first.ok) throw first.error;

			const stray = logged(goal, { data: { activityId: Bun.randomUUIDv7(), amount: 1 } });
			const serverOnly = {
				id: Bun.randomUUIDv7(),
				goalId: goal.goalId,
				type: 'retro.ended' as const,
				v: 1 as const,
				occurredAt: '2026-11-21T10:00:00.000Z',
				data: {},
			};
			const late = marked(goal, 'day.marked_offline', '2026-11-22', '2026-11-21T17:00:00.000Z');
			const lateUnmark = marked(
				goal,
				'day.unmarked_offline',
				'2026-11-22',
				'2026-11-22T03:00:00.000Z',
			);
			const early = marked(goal, 'day.marked_offline', '2026-11-22', '2026-11-21T16:59:59.000Z');
			const ghost = logged(goal, { goalId: Bun.randomUUIDv7() });
			const theirs = logged(stranger);
			const notRunning = logged(drafting);
			const badArea = {
				id: Bun.randomUUIDv7(),
				goalId: goal.goalId,
				type: 'debt.rated' as const,
				v: 1 as const,
				occurredAt: '2026-11-21T10:00:00.000Z',
				data: { areaId: Bun.randomUUIDv7(), date: '2026-11-21', rating: 'easy' as const },
			};
			const taken = logged(goal, { id: await takenId(tx) });
			const batch = [
				ok1,
				dup,
				ok1,
				stray,
				serverOnly,
				late,
				lateUnmark,
				early,
				ghost,
				theirs,
				notRunning,
				badArea,
				taken,
			];
			const pushed = await pushFacts(
				deps,
				{ userId, body: { deviceId: dev.id, facts: batch } },
				signal(),
			);
			if (!pushed.ok) throw pushed.error;
			expect(pushed.value.results.map(({ outcome, reason }) => [outcome, reason])).toEqual([
				['stored', undefined],
				['duplicate', undefined],
				['duplicate', undefined], // ok1 repeated in the same push
				['rejected', 'activity_not_in_plan'],
				['rejected', 'type_not_allowed'],
				['rejected', 'offline_mark_too_late'],
				['rejected', 'unmark_too_late'],
				['stored', undefined],
				['rejected', 'goal_not_found'],
				['rejected', 'goal_not_found'],
				['rejected', 'goal_not_running'],
				['rejected', 'area_not_in_goal'],
				['rejected', 'id_taken'],
			]);
			const stored = (await loadGoalFacts(tx, userId, goal.goalId)).map((f) => f.id).sort();
			expect(stored).toEqual([dup.id, ok1.id, early.id].sort());
			expect(pushed.value.lastSeq).toBe('3');
		});
	});

	test('activity and marks on a goal that is not running are goal_not_running', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			const dev = device();
			await registerDevice(deps, { userId, body: dev }, signal());
			const goal = await seedGoal(tx, userId, 'retrospective');
			const facts = [
				logged(goal),
				marked(goal, 'day.marked_offline', '2026-12-30', '2026-11-21T10:00:00.000Z'),
			];
			const pushed = await pushFacts(deps, { userId, body: { deviceId: dev.id, facts } }, signal());
			if (!pushed.ok) throw pushed.error;
			expect(pushed.value.results.map((r) => r.reason)).toEqual([
				'goal_not_running',
				'goal_not_running',
			]);
			expect(pushed.value.lastSeq).toBe('0');
		});
	});

	test('an unknown device is refused and leaves nothing', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			const goal = await seedGoal(tx, userId);
			const fact = logged(goal);
			const pushed = await pushFacts(
				deps,
				{ userId, body: { deviceId: Bun.randomUUIDv7(), facts: [fact] } },
				signal(),
			);
			expect(pushed).toMatchObject({ ok: false, error: { code: 'journal.unknown_device' } });
			expect(await loadGoalFacts(tx, userId, goal.goalId)).toEqual([]);
		});
	});

	test('more facts than the ceiling is refused whole', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			const dev = device();
			await registerDevice(deps, { userId, body: dev }, signal());
			const goal = await seedGoal(tx, userId);
			const facts = [logged(goal), logged(goal), logged(goal)];
			const pushed = await pushFacts(deps, { userId, body: { deviceId: dev.id, facts } }, signal());
			expect(pushed).toMatchObject({ ok: false, error: { code: 'journal.too_many_facts' } });
			expect(await loadGoalFacts(tx, userId, goal.goalId)).toEqual([]);
		}, 2);
	});
});
