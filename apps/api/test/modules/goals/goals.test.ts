import { describe, expect, test } from 'bun:test';
import { loadGoalFacts, setGoalStatus } from '@tsundoku/db';
import { engine } from '../../support/engine.ts';
import { approvePlan } from '#src/modules/goals/use-cases/approve-plan.ts';
import { createGoal } from '#src/modules/goals/use-cases/create-goal.ts';
import { getGoal } from '#src/modules/goals/use-cases/get-goal.ts';
import { listGoals } from '#src/modules/goals/use-cases/list-goals.ts';
import { renameGoal } from '#src/modules/goals/use-cases/rename-goal.ts';
import {
	createBody,
	curriculumFor,
	goalsDeps,
	inRollback,
	insertUser,
	live,
	setTimezone,
} from './support.ts';

const maybe = live ? describe : describe.skip;
const signal = () => AbortSignal.timeout(5000);

maybe('goals use cases', () => {
	test('create makes a drafting goal in the settings timezone, with its goal.created fact', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			await setTimezone(tx, userId, 'Europe/Berlin');
			const made = await createGoal(
				goalsDeps(deps.database),
				{ userId, body: createBody(2) },
				signal(),
			);
			if (!made.ok) throw made.error;
			expect(made.value).toMatchObject({
				status: 'drafting',
				timezone: 'Europe/Berlin',
				rangeActiveDays: 30,
				offlineCapPerMonth: null,
				areas: [{ name: 'Area 1' }, { name: 'Area 2' }],
			});
			const facts = await loadGoalFacts(tx, userId, made.value.id);
			expect(facts.map((f) => f.type)).toEqual(['goal.created']);
			// The fact and the projection say the same thing.
			expect(facts[0]).toMatchObject({
				goalId: made.value.id,
				occurredAt: '2026-11-21T10:00:00.000Z',
				data: {
					title: made.value.title,
					areas: made.value.areas,
					rangeActiveDays: made.value.rangeActiveDays,
					startDate: made.value.startDate,
					timezone: made.value.timezone,
					caps: {},
				},
			});
			const capped = await createGoal(
				goalsDeps(deps.database),
				{ userId, body: createBody(1, { offlineCapPerMonth: 4 }) },
				signal(),
			);
			if (!capped.ok) throw capped.error;
			expect(capped.value.offlineCapPerMonth).toBe(4);
			const [cappedFact] = await loadGoalFacts(tx, userId, capped.value.id);
			expect(cappedFact?.data).toMatchObject({ caps: { offlinePerMonth: 4 } });
		});
	});

	test('rename changes the title in the row and the log, in any status, and refuses a stranger', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			const d = goalsDeps(deps.database);
			const made = await createGoal(d, { userId, body: createBody(1) }, signal());
			if (!made.ok) throw made.error;
			const goalId = made.value.id;
			const renamed = await renameGoal(d, { userId, goalId, body: { title: 'Ship' } }, signal());
			expect(renamed).toMatchObject({ ok: true, value: { id: goalId, title: 'Ship', plan: null } });
			const facts = await loadGoalFacts(tx, userId, goalId);
			expect(facts.map((f) => f.type)).toEqual(['goal.created', 'goal.renamed']);
			expect(facts[1]?.data).toEqual({ title: 'Ship' });
			// The fold reads past it: a renamed goal's state is the one it had.
			engine.fold({ facts, today: '2026-11-23', rules: {}, keepClosed: 0 });

			await setGoalStatus(tx, userId, goalId, 'ended');
			const late = await renameGoal(d, { userId, goalId, body: { title: 'Done' } }, signal());
			expect(late.ok && late.value.title).toBe('Done');

			const stranger = await insertUser(tx);
			const refused = await renameGoal(
				d,
				{ userId: stranger, goalId, body: { title: 'Mine' } },
				signal(),
			);
			expect(refused).toMatchObject({ ok: false, error: { code: 'goals.not_found' } });
		});
	});

	test('a start date before the local today is refused, today and later are fine', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			// 10:00 UTC is already the 22nd in Kiritimati.
			await setTimezone(tx, userId, 'Pacific/Kiritimati');
			const d = goalsDeps(deps.database);
			const late = await createGoal(
				d,
				{ userId, body: createBody(1, { startDate: '2026-11-21' }) },
				signal(),
			);
			expect(late).toMatchObject({ ok: false, error: { code: 'goals.start_date_in_past' } });
			const today = await createGoal(
				d,
				{ userId, body: createBody(1, { startDate: '2026-11-22' }) },
				signal(),
			);
			expect(today.ok).toBe(true);
		});
	});

	test('a 4th active area is refused as combination_locked; an ended goal frees its areas', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			const d = goalsDeps(deps.database);
			const three = await createGoal(d, { userId, body: createBody(3) }, signal());
			if (!three.ok) throw three.error;
			const fourth = await createGoal(d, { userId, body: createBody(1) }, signal());
			expect(fourth).toMatchObject({ ok: false, error: { code: 'goals.combination_locked' } });
			await setGoalStatus(tx, userId, three.value.id, 'ended');
			expect((await createGoal(d, { userId, body: createBody(1) }, signal())).ok).toBe(true);
		});
	});

	test('create, approve and the facts fold to a running goal', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			const d = goalsDeps(deps.database);
			const made = await createGoal(d, { userId, body: createBody(2) }, signal());
			if (!made.ok) throw made.error;
			const curriculum = curriculumFor(made.value);
			const approved = await approvePlan(
				d,
				{ userId, goalId: made.value.id, body: { curriculum } },
				signal(),
			);
			if (!approved.ok) throw approved.error;
			expect(approved.value.status).toBe('running');
			expect(approved.value.plan).toMatchObject({ version: 1, curriculum });

			const read = await getGoal(deps, { userId, goalId: made.value.id }, signal());
			expect(read.ok && read.value.plan?.version).toBe(1);

			const facts = await loadGoalFacts(tx, userId, made.value.id);
			expect(facts.map((f) => f.type)).toEqual(['goal.created', 'plan.approved']);
			const { state } = engine.fold({ facts, today: '2026-11-23', rules: {}, keepClosed: 0 });
			expect(facts[1]).toMatchObject({
				goalId: made.value.id,
				data: { planVersion: 1, curriculum },
			});
			expect(state.phase).toBe('running');
			expect(state.carry).toMatchObject({
				startDate: made.value.startDate,
				timezone: made.value.timezone,
				rangeActiveDays: made.value.rangeActiveDays,
				offlinePerMonthCap: null,
			});
			expect(state.carry.areas.map((a) => a.areaId)).toEqual(made.value.areas.map((a) => a.id));
			expect(state.carry.plans).toHaveLength(1);
			expect(state.carry.plans[0]?.curriculum).toEqual(curriculum);
		});
	});

	test('create and approve each publish facts.appended with the seq they wrote, after commit', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			const sent: unknown[] = [];
			const d = { ...goalsDeps(deps.database), publish: (...args: unknown[]) => sent.push(args) };
			const made = await createGoal(d, { userId, body: createBody(1) }, signal());
			if (!made.ok) throw made.error;
			const curriculum = curriculumFor(made.value);
			await approvePlan(d, { userId, goalId: made.value.id, body: { curriculum } }, signal());
			const seqs = (await loadGoalFacts(tx, userId, made.value.id)).map((f) => f.seq);
			expect(sent).toEqual(
				seqs.map((lastSeq) => [userId, { type: 'facts.appended', v: 1, data: { lastSeq } }]),
			);
			// A refused create writes nothing and tells nobody.
			sent.length = 0;
			await createGoal(d, { userId, body: createBody(1, { startDate: '2000-01-01' }) }, signal());
			expect(sent).toEqual([]);
		});
	});

	test('an invalid curriculum is a 422 with its issues and leaves the goal drafting', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			const d = goalsDeps(deps.database);
			const made = await createGoal(d, { userId, body: createBody(1) }, signal());
			if (!made.ok) throw made.error;
			const curriculum = curriculumFor(made.value);
			curriculum.areas[0]!.milestones[0]!.days = 5;
			const refused = await approvePlan(
				d,
				{ userId, goalId: made.value.id, body: { curriculum } },
				signal(),
			);
			expect(refused).toMatchObject({
				ok: false,
				error: {
					code: 'goals.invalid_curriculum',
					kind: 'unprocessable',
					details: {
						issues: [{ code: 'curriculum.range_not_covered', areaId: made.value.areas[0]!.id }],
					},
				},
			});
			const read = await getGoal(deps, { userId, goalId: made.value.id }, signal());
			expect(read.ok && [read.value.status, read.value.plan]).toEqual(['drafting', null]);
			expect(await loadGoalFacts(tx, userId, made.value.id)).toHaveLength(1);
		});
	});

	test('approving twice is not_drafting', async () => {
		await inRollback(async (deps, tx) => {
			const userId = await insertUser(tx);
			const d = goalsDeps(deps.database);
			const made = await createGoal(d, { userId, body: createBody(1) }, signal());
			if (!made.ok) throw made.error;
			const input = {
				userId,
				goalId: made.value.id,
				body: { curriculum: curriculumFor(made.value) },
			};
			expect((await approvePlan(d, input, signal())).ok).toBe(true);
			expect(await approvePlan(d, input, signal())).toMatchObject({
				ok: false,
				error: { code: 'goals.not_drafting' },
			});
		});
	});

	test("another user's goal is not found, and is not listed", async () => {
		await inRollback(async (deps, tx) => {
			const owner = await insertUser(tx);
			const other = await insertUser(tx);
			const d = goalsDeps(deps.database);
			const made = await createGoal(d, { userId: owner, body: createBody(1) }, signal());
			if (!made.ok) throw made.error;
			const notFound = { ok: false, error: { code: 'goals.not_found' } };
			expect(await getGoal(deps, { userId: other, goalId: made.value.id }, signal())).toMatchObject(
				notFound,
			);
			expect(
				await approvePlan(
					d,
					{ userId: other, goalId: made.value.id, body: { curriculum: curriculumFor(made.value) } },
					signal(),
				),
			).toMatchObject(notFound);
			expect(await getGoal(deps, { userId: owner, goalId: 'not-an-id' }, signal())).toMatchObject(
				notFound,
			);
			const theirs = await listGoals(deps, other, signal());
			expect(theirs).toEqual({ ok: true, value: [] });
			const mine = await listGoals(deps, owner, signal());
			expect(mine.ok && mine.value.map((g) => g.id)).toEqual([made.value.id]);
		});
	});
});
