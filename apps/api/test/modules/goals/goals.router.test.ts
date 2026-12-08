import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { GoalDetailView, GoalView, ProblemView } from '@tsundoku/contracts';
import { withRollback } from '@tsundoku/db/testing';
import { Lifecycle } from '@tsundoku/lib/lifecycle';
import { silentLogger } from '@tsundoku/lib/log';
import { createApp } from '#src/bootstrap/app.ts';
import { createGoalsModule } from '#src/modules/goals/goals.module.ts';
import { httpLimits } from '../../support/app.ts';
import { createBody, curriculumFor, database, goalsDeps, insertUser, live } from './support.ts';

const maybe = live ? describe : describe.skip;
const json = { authorization: 'Bearer t', 'content-type': 'application/json' };

function appFor(userId: string | undefined, db: Parameters<typeof goalsDeps>[0]) {
	const lifecycle = new Lifecycle(silentLogger());
	lifecycle.markReady();
	return createApp({
		logger: silentLogger(),
		lifecycle,
		modules: [createGoalsModule(goalsDeps(db))],
		authenticate: async () =>
			userId === undefined
				? undefined
				: {
						user: { id: userId, email: 'a@example.test', name: 'T', emailVerified: true },
						sessionId: 's',
					},
		...httpLimits,
		debugRoutes: false,
	});
}

const post = (app: ReturnType<typeof appFor>, path: string, body: unknown) =>
	app.request(path, { method: 'POST', headers: json, body: JSON.stringify(body) });

describe('goals router without a session', () => {
	test('every route is 401', async () => {
		const app = appFor(undefined, { db: {} as never, control: {} as never });
		const get = { headers: { authorization: 'Bearer t' } };
		expect((await post(app, '/goals', createBody(1))).status).toBe(401);
		expect((await app.request('/goals', get)).status).toBe(401);
		expect((await app.request(`/goals/${Bun.randomUUIDv7()}`, get)).status).toBe(401);
		expect((await post(app, `/goals/${Bun.randomUUIDv7()}/plan`, {})).status).toBe(401);
		expect((await post(app, `/goals/${Bun.randomUUIDv7()}/rename`, {})).status).toBe(401);
	});
});

maybe('goals router', () => {
	test('create 201, approve 200, read, list; bodies are validated; the 4th area is 409', async () => {
		await withRollback(database.db, async (tx) => {
			const userId = await insertUser(tx);
			const app = appFor(userId, { db: tx, control: database.control });

			const bad = await post(app, '/goals', createBody(4));
			expect(bad.status).toBe(400);
			expect((await post(app, '/goals', createBody(1, { rangeActiveDays: 3 }))).status).toBe(400);

			const created = await post(app, '/goals', createBody(2));
			expect(created.status).toBe(201);
			const goal = v.parse(GoalView, await created.json());
			expect(goal.status).toBe('drafting');

			const locked = await post(app, '/goals', createBody(2));
			expect(locked.status).toBe(409);
			expect(v.parse(ProblemView, await locked.json()).code).toBe('goals.combination_locked');

			const invalid = curriculumFor(goal);
			invalid.areas.pop();
			const refused = await post(app, `/goals/${goal.id}/plan`, { curriculum: invalid });
			expect(refused.status).toBe(422);
			const problem = v.parse(ProblemView, await refused.json());
			expect(problem.code).toBe('goals.invalid_curriculum');
			expect(problem.details).toEqual({
				issues: [
					{
						code: 'curriculum.area_mismatch',
						areaId: goal.areas[1]!.id,
						message: expect.any(String),
					},
				],
			});

			const approved = await post(app, `/goals/${goal.id}/plan`, {
				curriculum: curriculumFor(goal),
			});
			expect(approved.status).toBe(200);
			expect(v.parse(GoalDetailView, await approved.json()).status).toBe('running');
			const again = await post(app, `/goals/${goal.id}/plan`, { curriculum: curriculumFor(goal) });
			expect(again.status).toBe(409);

			expect((await post(app, `/goals/${goal.id}/rename`, { title: '  ' })).status).toBe(400);
			const renamed = await post(app, `/goals/${goal.id}/rename`, { title: '  Ship it ' });
			expect(renamed.status).toBe(200);
			expect(v.parse(GoalDetailView, await renamed.json()).title).toBe('Ship it');

			const read = await app.request(`/goals/${goal.id}`, { headers: json });
			expect(v.parse(GoalDetailView, await read.json()).plan?.version).toBe(1);
			const list = await app.request('/goals', { headers: json });
			expect(v.parse(v.array(GoalView), await list.json()).map((g) => g.id)).toEqual([goal.id]);
			expect((await app.request(`/goals/${Bun.randomUUIDv7()}`, { headers: json })).status).toBe(
				404,
			);
			expect((await app.request('/goals/nope', { headers: json })).status).toBe(404);
		});
	});
});
