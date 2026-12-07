import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { TrialAttemptView } from '@tsundoku/contracts';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import { discardAttempt } from '#src/modules/trials/use-cases/discard-attempt.ts';
import { getRecord } from '#src/modules/trials/use-cases/get-record.ts';
import { saveAttempt } from '#src/modules/trials/use-cases/save-attempt.ts';
import { selfScoreAttempt } from '#src/modules/trials/use-cases/self-score-attempt.ts';
import { startAttempt } from '#src/modules/trials/use-cases/start-attempt.ts';
import type { TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';
import { memoryRateLimit } from '../../support/rate-limit.ts';
import { live, makeUser, never, removeUsers, startPool } from '../../support/progress-world.ts';
import { goalWithTrials, owner, replacePlan, trial, trialsWorld } from './support.ts';

let pool: WorkerPool;
beforeAll(async () => {
	if (live) pool = await startPool();
});
afterAll(async () => {
	await removeUsers();
	await pool?.[Symbol.asyncDispose]();
});

const codeOf = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? 'ok' : r.error!.code);

async function start(deps: TrialsModuleDeps, userId: string, goalId: string, milestoneId: string) {
	const r = await startAttempt(deps, { userId, goalId, milestoneId }, never);
	if (!r.ok) throw r.error;
	return r.value;
}

describe.skipIf(!live)('trial attempts', () => {
	test('the record lists every milestone with its trial and no attempts', async () => {
		const g = await goalWithTrials(trial, null);
		const { deps } = trialsWorld(pool);
		const r = await getRecord(deps, { userId: g.userId, goalId: g.goalId }, never);
		if (!r.ok) throw r.error;
		expect(r.value).toEqual({
			aiGrading: 'available',
			providers: ['primary', 'fallback'],
			milestones: [
				{
					milestoneId: g.m1,
					title: 'Two pointers',
					trial,
					helpCount: 0,
					started: true,
					attempts: [],
				},
				{ milestoneId: g.m2, title: 'Sliding window', helpCount: 0, started: false, attempts: [] },
			],
		});
		const off = trialsWorld(pool, [], { llm: { enabled: false, complete: async () => undefined } });
		const offRecord = await getRecord(off.deps, { userId: g.userId, goalId: g.goalId }, never);
		expect(offRecord.ok && offRecord.value.aiGrading).toBe('off');
	});

	test('starting an attempt snapshots the trial and stamps started_at; a later revision leaves it', async () => {
		const g = await goalWithTrials();
		const { deps } = trialsWorld(pool);
		const { attempt, created } = await start(deps, g.userId, g.goalId, g.m1);
		expect(created).toBe(true);
		expect(attempt).toMatchObject({
			state: 'drafting',
			rubric: trial,
			explanation: '',
			followups: [],
			selfScored: false,
			startedAt: '2026-11-21T10:00:00.000Z',
		});
		expect(attempt.deadline).toBeUndefined();
		const revised = structuredClone(g.curriculum);
		revised.areas[0]!.milestones[0]!.trial = { ...trial, task: 'Something else' };
		await replacePlan(g.userId, g.goalId, revised);
		const r = await getRecord(deps, { userId: g.userId, goalId: g.goalId }, never);
		if (!r.ok) throw r.error;
		expect(r.value.milestones[0]!.trial!.task).toBe('Something else');
		expect(r.value.milestones[0]!.attempts[0]!.rubric).toEqual(trial);
	});

	test('a timed trial has a deadline', async () => {
		const g = await goalWithTrials({ ...trial, timeLimitMin: 30 });
		const { attempt } = await start(trialsWorld(pool).deps, g.userId, g.goalId, g.m1);
		expect(attempt.deadline).toBe('2026-11-21T10:30:00.000Z');
	});

	test('starting twice returns the same open attempt', async () => {
		const g = await goalWithTrials();
		const { deps } = trialsWorld(pool);
		const first = await start(deps, g.userId, g.goalId, g.m1);
		const again = await start(deps, g.userId, g.goalId, g.m1);
		expect(again).toEqual({ attempt: first.attempt, created: false });
		const both = await Promise.all([
			startAttempt(deps, { userId: g.userId, goalId: g.goalId, milestoneId: g.m2 }, never),
			startAttempt(deps, { userId: g.userId, goalId: g.goalId, milestoneId: g.m2 }, never),
		]);
		// A milestone that has not started refuses both; the race itself is the index's.
		expect(both.map(codeOf)).toEqual(['trials.not_started', 'trials.not_started']);
	});

	test('refusals: not started, no trial, someone else, unknown milestone', async () => {
		const g = await goalWithTrials(null, trial);
		const { deps } = trialsWorld(pool);
		const ask = (milestoneId: string, userId = g.userId) =>
			startAttempt(deps, { userId, goalId: g.goalId, milestoneId }, never).then(codeOf);
		expect(await ask(g.m2)).toBe('trials.not_started');
		const none = await goalWithTrials(trial, trial);
		const plain = structuredClone(none.curriculum);
		delete plain.areas[0]!.milestones[0]!.trial;
		await replacePlan(none.userId, none.goalId, plain);
		expect(
			await startAttempt(
				deps,
				{ userId: none.userId, goalId: none.goalId, milestoneId: none.m1 },
				never,
			).then(codeOf),
		).toBe('trials.none');
		expect(await ask(g.m1, await makeUser())).toBe('goals.not_found');
		expect(await ask(Bun.randomUUIDv7())).toBe('trials.not_found');
		expect(await ask('not-a-uuid')).toBe('trials.not_found');
	});

	test('the daily maximum counts started attempts, discarded ones too', async () => {
		const g = await goalWithTrials();
		const { deps, clock } = trialsWorld(pool);
		const limited = { ...deps, dailyMax: 1, limit: memoryRateLimit(clock) };
		const { attempt } = await start(limited, g.userId, g.goalId, g.m1);
		expect(
			await discardAttempt(limited, { userId: g.userId, attemptId: attempt.id }, never),
		).toEqual({
			ok: true,
			value: undefined,
		});
		const again = await startAttempt(
			limited,
			{ userId: g.userId, goalId: g.goalId, milestoneId: g.m1 },
			never,
		);
		expect(codeOf(again)).toBe('common.request.rate_limited');
	});

	test('saving: the evidence kind must match, and only while drafting', async () => {
		const g = await goalWithTrials();
		const { deps } = trialsWorld(pool);
		const { attempt } = await start(deps, g.userId, g.goalId, g.m1);
		const save = (body: Parameters<typeof saveAttempt>[1]['body'], userId = g.userId) =>
			saveAttempt(deps, { userId, attemptId: attempt.id, body }, never);
		const saved = await save({
			explanation: 'Sorted order',
			evidence: { kind: 'text', answer: 'x' },
		});
		expect(saved.ok && (saved.value as TrialAttemptView).explanation).toBe('Sorted order');
		expect(codeOf(await save({ explanation: 'x', evidence: { kind: 'code', snippet: 'y' } }))).toBe(
			'trials.evidence_mismatch',
		);
		expect(codeOf(await save({ explanation: 'x' }, await makeUser()))).toBe('trials.not_found');
		await owner.sql`update trial_attempt set state = 'asking' where id = ${attempt.id}`;
		expect(codeOf(await save({ explanation: 'later' }))).toBe('trials.not_editable');
		expect(
			codeOf(await discardAttempt(deps, { userId: g.userId, attemptId: attempt.id }, never)),
		).toBe('trials.not_editable');
	});
});

describe.skipIf(!live)('self-scoring', () => {
	const allMet = (criteria: string[]) =>
		criteria.map((criterion) => ({ criterion, score: 2 as const, reason: 'I can show it' }));
	const selfCriteria = ['correct', 'complete', 'limits', trial.criteria[0]!];

	async function drafted(deps: TrialsModuleDeps) {
		const g = await goalWithTrials();
		const { attempt } = await start(deps, g.userId, g.goalId, g.m1);
		const body = { explanation: 'Sorted order', evidence: { kind: 'text' as const, answer: 'x' } };
		await saveAttempt(deps, { userId: g.userId, attemptId: attempt.id, body }, never);
		return { ...g, attemptId: attempt.id };
	}

	test('while AI grading is available it is refused', async () => {
		const { deps } = trialsWorld(pool);
		const a = await drafted(deps);
		const body = { scores: allMet(selfCriteria) };
		const r = await selfScoreAttempt(
			deps,
			{ userId: a.userId, attemptId: a.attemptId, body },
			never,
		);
		expect(codeOf(r)).toBe('trials.ai_grading');
	});

	test('with AI off it passes on the same rule, labelled self-scored', async () => {
		const { deps, sent } = trialsWorld(pool, [], {
			llm: { enabled: false, complete: async () => undefined },
		});
		const a = await drafted(deps);
		const body = { scores: allMet(selfCriteria).toReversed() };
		const r = await selfScoreAttempt(
			deps,
			{ userId: a.userId, attemptId: a.attemptId, body },
			never,
		);
		if (!r.ok) throw r.error;
		expect(r.value).toMatchObject({
			state: 'passed',
			selfScored: true,
			submittedAt: '2026-11-21T10:00:00.000Z',
			result: { score: 100, passed: true, overTime: false, practise: [] },
		});
		expect(r.value.result!.criteria.map((c) => c.criterion)).toEqual(selfCriteria);
		expect(sent).toEqual([
			{
				type: 'trial.updated',
				v: 1,
				data: { goalId: a.goalId, attemptId: a.attemptId, state: 'passed' },
			},
		]);
		const zero = await drafted(deps);
		const scores = allMet(selfCriteria).map((s, i) => (i === 0 ? { ...s, score: 0 as const } : s));
		const low = await selfScoreAttempt(
			deps,
			{ userId: zero.userId, attemptId: zero.attemptId, body: { scores } },
			never,
		);
		expect(low.ok && low.value.state).toBe('not_yet');
	});

	test('a missing, repeated or extra criterion is refused; an empty attempt too', async () => {
		const { deps } = trialsWorld(pool, [], {
			llm: { enabled: false, complete: async () => undefined },
		});
		const a = await drafted(deps);
		const ask = (criteria: string[]) =>
			selfScoreAttempt(
				deps,
				{ userId: a.userId, attemptId: a.attemptId, body: { scores: allMet(criteria) } },
				never,
			).then(codeOf);
		expect(await ask(selfCriteria.slice(1))).toBe('trials.rubric_mismatch');
		expect(await ask([...selfCriteria, 'correct'])).toBe('trials.rubric_mismatch');
		expect(await ask([...selfCriteria, 'follow-ups'])).toBe('trials.rubric_mismatch');
		const g = await goalWithTrials();
		const { attempt } = await start(deps, g.userId, g.goalId, g.m1);
		const body = { scores: allMet(selfCriteria) };
		expect(
			codeOf(
				await selfScoreAttempt(deps, { userId: g.userId, attemptId: attempt.id, body }, never),
			),
		).toBe('trials.incomplete');
	});
});
