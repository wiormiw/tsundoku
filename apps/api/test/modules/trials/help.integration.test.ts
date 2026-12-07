import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ok } from '@tsundoku/lib/result';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import { getHelp } from '#src/modules/trials/use-cases/get-help.ts';
import { getRecord } from '#src/modules/trials/use-cases/get-record.ts';
import { requestHelp } from '#src/modules/trials/use-cases/request-help.ts';
import { writeHint } from '#src/modules/trials/use-cases/write-hint.ts';
import type { TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';
import { memoryRateLimit } from '../../support/rate-limit.ts';
import { live, never, removeUsers, startPool } from '../../support/progress-world.ts';
import { goalWithTrials, owner, trialsWorld } from './support.ts';

let pool: WorkerPool;
const requests: string[] = [];
beforeAll(async () => {
	if (live) pool = await startPool();
});
afterAll(async () => {
	if (live) {
		const ids = `{${requests.join(',')}}`;
		await owner.sql`delete from outbox where (payload->>'requestId')::uuid = any(${ids}::uuid[])`;
	}
	await removeUsers();
	await pool?.[Symbol.asyncDispose]();
});

const codeOf = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? 'ok' : r.error!.code);
const body = { rung: 'nudge' as const, blocker: 'Why does the left pointer only move right?' };

async function ask(deps: TrialsModuleDeps, userId: string, goalId: string, activityId: string) {
	const r = await requestHelp(deps, { userId, goalId, activityId, body }, never);
	if (r.ok) requests.push(r.value.requestId);
	return r;
}

describe.skipIf(!live)('help when stuck', () => {
	test('asking counts once on the milestone and answers pending; the job writes the hint', async () => {
		const g = await goalWithTrials();
		const w = trialsWorld(pool, [{ hint: 'What happens to the sum when left moves right?' }]);
		const asked = await ask(w.deps, g.userId, g.goalId, g.activityId);
		if (!asked.ok) throw asked.error;
		expect(asked.value.state).toBe('pending');
		const { requestId } = asked.value;
		const outbox =
			await owner.sql`select key, type from outbox where payload->>'requestId' = ${requestId}`;
		expect([...outbox]).toEqual([{ key: `help.hint:${requestId}`, type: 'help.hint' }]);

		expect(await writeHint(w.deps, { userId: g.userId, requestId }, never)).toEqual(ok(undefined));
		expect(await getHelp(w.deps, { userId: g.userId, requestId }, never)).toEqual(
			ok({ requestId, state: 'ready', hint: 'What happens to the sum when left moves right?' }),
		);
		expect(w.sent).toEqual([{ type: 'help.updated', v: 1, data: { requestId, state: 'ready' } }]);
		const prompt = w.asked[0]!.messages;
		expect(prompt[0]!.content).toContain('no answer');
		expect(JSON.parse(prompt[1]!.content)).toMatchObject({
			activity: 'Practise',
			deliverable: 'Solve 3 problems',
			milestone: 'Two pointers',
			blocker: body.blocker,
		});

		// Run again: the hint stands and nobody is asked.
		await writeHint(w.deps, { userId: g.userId, requestId }, never);
		expect(w.asked).toHaveLength(1);

		const record = await getRecord(w.deps, { userId: g.userId, goalId: g.goalId }, never);
		expect(record.ok && record.value.milestones.map((m) => m.helpCount)).toEqual([1, 0]);
		await ask(w.deps, g.userId, g.goalId, g.activityId);
		const again = await getRecord(w.deps, { userId: g.userId, goalId: g.goalId }, never);
		expect(again.ok && again.value.milestones[0]!.helpCount).toBe(2);
	});

	test('no provider: the hint fails, and another user cannot read it', async () => {
		const g = await goalWithTrials();
		const w = trialsWorld(pool, [undefined]);
		const asked = await ask(w.deps, g.userId, g.goalId, g.activityId);
		if (!asked.ok) throw asked.error;
		const { requestId } = asked.value;
		await writeHint(w.deps, { userId: g.userId, requestId }, never);
		expect(await getHelp(w.deps, { userId: g.userId, requestId }, never)).toEqual(
			ok({ requestId, state: 'failed' }),
		);
		const stranger = await goalWithTrials();
		expect(codeOf(await getHelp(w.deps, { userId: stranger.userId, requestId }, never))).toBe(
			'trials.not_found',
		);
	});

	test('AI off is refused and counts nothing; unknown activity, over budget', async () => {
		const g = await goalWithTrials();
		const { deps, clock } = trialsWorld(pool);
		const off = { ...deps, llm: { enabled: false, complete: async () => undefined } };
		expect(codeOf(await ask(off, g.userId, g.goalId, g.activityId))).toBe('planner.ai_off');
		const record = await getRecord(deps, { userId: g.userId, goalId: g.goalId }, never);
		expect(record.ok && record.value.milestones[0]!.helpCount).toBe(0);
		expect(codeOf(await ask(deps, g.userId, g.goalId, Bun.randomUUIDv7()))).toBe(
			'trials.not_found',
		);
		const limited = { ...deps, helpDailyMax: 1, helpLimit: memoryRateLimit(clock) };
		expect(codeOf(await ask(limited, g.userId, g.goalId, g.activityId))).toBe('ok');
		expect(codeOf(await ask(limited, g.userId, g.goalId, g.activityId))).toBe(
			'common.request.rate_limited',
		);
	});
});
