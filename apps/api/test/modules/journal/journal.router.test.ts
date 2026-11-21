import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { DeviceView, ProblemView, PushResultView } from '@tsundoku/contracts';
import { withRollback } from '@tsundoku/db/testing';
import { Lifecycle } from '@tsundoku/lib/lifecycle';
import { silentLogger } from '@tsundoku/lib/log';
import { createApp } from '#src/bootstrap/app.ts';
import { createJournalModule } from '#src/modules/journal/journal.module.ts';
import { httpLimits } from '../../support/app.ts';
import { database, device, insertUser, journalDeps, live, logged, seedGoal } from './support.ts';

const maybe = live ? describe : describe.skip;
const json = { authorization: 'Bearer t', 'content-type': 'application/json' };

function appFor(userId: string | undefined, db: Parameters<typeof journalDeps>[0], max?: number) {
	const lifecycle = new Lifecycle(silentLogger());
	lifecycle.markReady();
	return createApp({
		logger: silentLogger(),
		lifecycle,
		modules: [createJournalModule(journalDeps(db, max))],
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

describe('journal router without a session', () => {
	test('every route is 401', async () => {
		const app = appFor(undefined, { db: {} as never, control: {} as never });
		expect((await post(app, '/devices', device())).status).toBe(401);
		expect((await post(app, '/facts', { deviceId: Bun.randomUUIDv7(), facts: [] })).status).toBe(
			401,
		);
	});
});

maybe('journal router', () => {
	test('register 200 and idempotent; push answers per fact; bad input is 400', async () => {
		await withRollback(database.db, async (tx) => {
			const userId = await insertUser(tx);
			const goal = await seedGoal(tx, userId);
			const app = appFor(userId, { db: tx, control: database.control }, 2);
			const dev = device();

			const reg = await post(app, '/devices', dev);
			expect(reg.status).toBe(200);
			expect(v.parse(DeviceView, await reg.json())).toMatchObject({ id: dev.id, name: 'Pixel' });
			expect((await post(app, '/devices', dev)).status).toBe(200);
			expect((await post(app, '/devices', { ...dev, platform: 'toaster' })).status).toBe(400);

			const fact = logged(goal);
			const pushed = await post(app, '/facts', { deviceId: dev.id, facts: [fact] });
			expect(pushed.status).toBe(200);
			expect(v.parse(PushResultView, await pushed.json())).toEqual({
				results: [{ id: fact.id, outcome: 'stored' }],
				lastSeq: '1',
			});
			const again = v.parse(
				PushResultView,
				await (await post(app, '/facts', { deviceId: dev.id, facts: [fact] })).json(),
			);
			expect(again.results[0]!.outcome).toBe('duplicate');

			expect((await post(app, '/facts', { deviceId: dev.id, facts: [] })).status).toBe(400);
			const over = await post(app, '/facts', {
				deviceId: dev.id,
				facts: [logged(goal), logged(goal), logged(goal)],
			});
			expect(over.status).toBe(400);
			expect(v.parse(ProblemView, await over.json()).code).toBe('journal.too_many_facts');
			const unknown = await post(app, '/facts', { deviceId: Bun.randomUUIDv7(), facts: [fact] });
			expect(unknown.status).toBe(400);
			expect(v.parse(ProblemView, await unknown.json()).code).toBe('journal.unknown_device');
			expect((await post(app, '/facts', { deviceId: dev.id, facts: [{ id: 'x' }] })).status).toBe(
				400,
			);
		});
	});

	test('501 facts is a 400 under the default ceiling', async () => {
		await withRollback(database.db, async (tx) => {
			const userId = await insertUser(tx);
			const goal = await seedGoal(tx, userId);
			const app = appFor(userId, { db: tx, control: database.control });
			const dev = device();
			await post(app, '/devices', dev);
			const facts = Array.from({ length: 501 }, () => logged(goal));
			expect((await post(app, '/facts', { deviceId: dev.id, facts })).status).toBe(400);
			const some = Array.from({ length: 500 }, () => logged(goal));
			expect((await post(app, '/facts', { deviceId: dev.id, facts: some })).status).toBe(200);
		});
	});

	test('an amount of Infinity (1e999 as raw JSON text) is a 400 problem, never stored', async () => {
		await withRollback(database.db, async (tx) => {
			const userId = await insertUser(tx);
			const goal = await seedGoal(tx, userId);
			const app = appFor(userId, { db: tx, control: database.control });
			const dev = device();
			await post(app, '/devices', dev);
			// JSON.stringify would turn Infinity into null, so the body is written as text.
			const body =
				`{"deviceId":"${dev.id}","facts":[{"id":"${Bun.randomUUIDv7()}","goalId":"${goal.goalId}",` +
				`"type":"activity.logged","v":1,"occurredAt":"2026-11-21T10:00:00.000Z",` +
				`"data":{"activityId":"${goal.activityId}","amount":1e999}}]}`;
			const res = await app.request('/facts', { method: 'POST', headers: json, body });
			expect(res.status).toBe(400);
			expect(res.headers.get('content-type')).toContain('application/problem+json');
			expect(v.parse(ProblemView, await res.json()).status).toBe(400);
		});
	});

	test("registering another user's device id is a 409, not a 500", async () => {
		await withRollback(database.db, async (tx) => {
			const owner = await insertUser(tx);
			const thief = await insertUser(tx);
			const dev = device();
			expect(
				(await post(appFor(owner, { db: tx, control: database.control }), '/devices', dev)).status,
			).toBe(200);
			const res = await post(appFor(thief, { db: tx, control: database.control }), '/devices', dev);
			expect(res.status).toBe(409);
			expect(v.parse(ProblemView, await res.json()).code).toBe('journal.device_id_taken');
		});
	});
});
