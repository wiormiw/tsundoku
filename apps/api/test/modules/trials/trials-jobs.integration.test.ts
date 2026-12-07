import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Trial, TrialAttemptView } from '@tsundoku/contracts';
import { ok } from '@tsundoku/lib/result';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import { answerAttempt } from '#src/modules/trials/use-cases/answer-attempt.ts';
import { getRecord } from '#src/modules/trials/use-cases/get-record.ts';
import { discardAttempt } from '#src/modules/trials/use-cases/discard-attempt.ts';
import { gradeAttempt } from '#src/modules/trials/use-cases/grade-attempt.ts';
import { regradeAttempt } from '#src/modules/trials/use-cases/regrade-attempt.ts';
import { saveAttempt } from '#src/modules/trials/use-cases/save-attempt.ts';
import { rubricCriteria } from '#src/modules/trials/use-cases/score.ts';
import { selfScoreAttempt } from '#src/modules/trials/use-cases/self-score-attempt.ts';
import { startAttempt } from '#src/modules/trials/use-cases/start-attempt.ts';
import { submitAttempt } from '#src/modules/trials/use-cases/submit-attempt.ts';
import { writeFollowups } from '#src/modules/trials/use-cases/write-followups.ts';
import type { TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';
import { defaults } from '../../support/env.ts';
import { live, never, removeUsers, startPool } from '../../support/progress-world.ts';
import { goalWithTrials, owner, trial, trialsWorld, type Reply } from './support.ts';

let pool: WorkerPool;
beforeAll(async () => {
	if (live) pool = await startPool();
});
afterAll(async () => {
	await removeUsers();
	await pool?.[Symbol.asyncDispose]();
});

const made: string[] = [];
const codeOf = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? 'ok' : r.error!.code);
const EXPLANATION = 'Sorted order lets the pointers move one way, so each step drops candidates.';
const criteria = ['correct', 'complete', 'limits', 'follow-ups', trial.criteria[0]!];
const questions = (n = defaults.TRIAL_FOLLOWUPS) => ({
	questions: Array.from({ length: n }, (_, i) => `Question ${i + 1}?`),
});
const grade = (score: 0 | 1 | 2 = 2, quote = 'Sorted order lets the pointers move one way') => ({
	criteria: criteria.map((criterion) => ({ criterion, score, quote, reason: 'Fine.' })),
	practise: ['Duplicates in the input'],
});

/** A submitted attempt (asking), its follow-ups job not run yet. */
async function submitted(replies: Reply[], rubric: Trial = trial) {
	const w = trialsWorld(pool, replies);
	const g = await goalWithTrials(rubric);
	const started = await startAttempt(
		w.deps,
		{ userId: g.userId, goalId: g.goalId, milestoneId: g.m1 },
		never,
	);
	if (!started.ok) throw started.error;
	const attemptId = started.value.attempt.id;
	const body = {
		explanation: EXPLANATION,
		evidence: { kind: 'text' as const, answer: 'O(n) time' },
	};
	await saveAttempt(w.deps, { userId: g.userId, attemptId, body }, never);
	const sub = await submitAttempt(w.deps, { userId: g.userId, attemptId }, never);
	if (!sub.ok) throw sub.error;
	made.push(attemptId);
	const job = { userId: g.userId, attemptId };
	return { ...w, ...g, attemptId, job, submittedView: sub.value };
}

const outboxOf = (attemptId: string) =>
	owner.sql`select key, type from outbox where payload->>'attemptId' = ${attemptId} order by key` as Promise<
		{ key: string; type: string }[]
	>;

async function answered(w: Awaited<ReturnType<typeof submitted>>) {
	expect(await writeFollowups(w.deps, w.job, never)).toEqual(ok(undefined));
	const answers = Array.from(
		{ length: defaults.TRIAL_FOLLOWUPS },
		() => 'Skip equal values after a match.',
	);
	const r = await answerAttempt(
		w.deps,
		{ userId: w.userId, attemptId: w.attemptId, body: { answers } },
		never,
	);
	if (!r.ok) throw r.error;
	return r.value;
}

async function view(
	deps: TrialsModuleDeps,
	userId: string,
	goalId: string,
): Promise<TrialAttemptView> {
	const r = await getRecord(deps, { userId, goalId }, never);
	if (!r.ok) throw r.error;
	return r.value.milestones[0]!.attempts[0]!;
}

describe.skipIf(!live)('trial jobs', () => {
	test('submit moves to asking and enqueues one follow-ups job', async () => {
		const w = await submitted([]);
		expect(w.submittedView).toMatchObject({
			state: 'asking',
			submittedAt: '2026-11-21T10:00:00.000Z',
		});
		expect(await outboxOf(w.attemptId)).toEqual([
			{ key: `trial.followups:${w.attemptId}`, type: 'trial.followups' },
		]);
		await owner.sql`delete from outbox where payload->>'attemptId' = ${w.attemptId}`;
	});

	test('an empty attempt cannot be submitted; with AI off it is self-scored instead', async () => {
		const w = trialsWorld(pool);
		const g = await goalWithTrials();
		const s = await startAttempt(
			w.deps,
			{ userId: g.userId, goalId: g.goalId, milestoneId: g.m1 },
			never,
		);
		if (!s.ok) throw s.error;
		const attemptId = s.value.attempt.id;
		expect(codeOf(await submitAttempt(w.deps, { userId: g.userId, attemptId }, never))).toBe(
			'trials.incomplete',
		);
		const off = { ...w.deps, llm: { enabled: false, complete: async () => undefined } };
		const body = { explanation: 'x', evidence: { kind: 'text' as const, answer: 'y' } };
		await saveAttempt(w.deps, { userId: g.userId, attemptId, body }, never);
		// With AI off, handing in stops the clock and freezes the draft; scoring comes after.
		const handed = await submitAttempt(off, { userId: g.userId, attemptId }, never);
		expect(handed.ok && handed.value).toMatchObject({
			state: 'drafting',
			submittedAt: '2026-11-21T10:00:00.000Z',
		});
		expect(codeOf(await saveAttempt(off, { userId: g.userId, attemptId, body }, never))).toBe(
			'trials.not_editable',
		);
		expect(codeOf(await submitAttempt(off, { userId: g.userId, attemptId }, never))).toBe(
			'trials.not_editable',
		);
		expect(await outboxOf(attemptId)).toEqual([]);
	});

	test('a timed self-scored attempt is timed to the hand-in, not to the scoring', async () => {
		const w = trialsWorld(pool);
		const off = { ...w.deps, llm: { enabled: false, complete: async () => undefined } };
		const g = await goalWithTrials({ ...trial, timeLimitMin: 30 });
		const s = await startAttempt(
			off,
			{ userId: g.userId, goalId: g.goalId, milestoneId: g.m1 },
			never,
		);
		if (!s.ok) throw s.error;
		const attemptId = s.value.attempt.id;
		const body = { explanation: 'x', evidence: { kind: 'text' as const, answer: 'y' } };
		await saveAttempt(off, { userId: g.userId, attemptId, body }, never);
		w.clock.advance({ minutes: 29 });
		await submitAttempt(off, { userId: g.userId, attemptId }, never);
		w.clock.advance({ minutes: 5 });
		const scores = rubricCriteria({ ...trial, timeLimitMin: 30 }, true).map((criterion) => ({
			criterion,
			score: 2 as const,
			reason: 'met',
		}));
		const r = await selfScoreAttempt(off, { userId: g.userId, attemptId, body: { scores } }, never);
		expect(r.ok && r.value).toMatchObject({
			state: 'passed',
			selfScored: true,
			result: { overTime: false },
		});
	});

	test('the follow-ups job writes TRIAL_FOLLOWUPS questions at 0.3 and moves to answering; again, nothing', async () => {
		const w = await submitted(['not json', questions(), questions()]);
		expect(await writeFollowups(w.deps, w.job, never)).toEqual(ok(undefined));
		const a = await view(w.deps, w.userId, w.goalId);
		expect(a.state).toBe('answering');
		expect(a.followups).toEqual(questions().questions.map((question) => ({ question })));
		expect(w.asked.map((x) => x.temperature)).toEqual([0.3, 0.3]);
		expect(w.sent).toEqual([
			{
				type: 'trial.updated',
				v: 1,
				data: { goalId: w.goalId, attemptId: w.attemptId, state: 'answering' },
			},
		]);
		expect(await writeFollowups(w.deps, w.job, never)).toEqual(ok(undefined));
		expect(w.asked).toHaveLength(2);
	});

	test('a later attempt is told the earlier questions', async () => {
		const w = await submitted([questions(), grade(1)]);
		await answered(w);
		await gradeAttempt(w.deps, w.job, never);
		const next = await startAttempt(
			w.deps,
			{ userId: w.userId, goalId: w.goalId, milestoneId: w.m1 },
			never,
		);
		if (!next.ok) throw next.error;
		const attemptId = next.value.attempt.id;
		const body = { explanation: EXPLANATION, evidence: { kind: 'text' as const, answer: 'O(n)' } };
		await saveAttempt(w.deps, { userId: w.userId, attemptId, body }, never);
		await submitAttempt(w.deps, { userId: w.userId, attemptId }, never);
		made.push(attemptId);
		const replies = trialsWorld(pool, [questions()]);
		await writeFollowups(
			{ ...w.deps, llm: replies.deps.llm },
			{ userId: w.userId, attemptId },
			never,
		);
		const asked = JSON.parse(replies.asked[0]!.messages[1]!.content) as {
			earlierQuestions: string[];
		};
		expect(asked.earlierQuestions).toEqual(questions().questions);
	});

	test('answers must match the questions one to one', async () => {
		const w = await submitted([questions()]);
		await writeFollowups(w.deps, w.job, never);
		const r = await answerAttempt(
			w.deps,
			{ userId: w.userId, attemptId: w.attemptId, body: { answers: ['one'] } },
			never,
		);
		expect(codeOf(r)).toBe('trials.incomplete');
	});

	test('the grade job with valid quotes passes at temperature 0 and names the provider', async () => {
		const w = await submitted([questions(), grade(2)]);
		const after = await answered(w);
		expect(after.state).toBe('grading');
		expect(await gradeAttempt(w.deps, w.job, never)).toEqual(ok(undefined));
		const a = await view(w.deps, w.userId, w.goalId);
		expect(a).toMatchObject({
			state: 'passed',
			provider: 'primary',
			selfScored: false,
			result: { score: 100, passed: true, overTime: false, practise: [] },
		});
		expect(a.followups.every((f) => f.answer === 'Skip equal values after a match.')).toBe(true);
		expect(w.asked.at(-1)!.temperature).toBe(0);
		expect(await gradeAttempt(w.deps, w.job, never)).toEqual(ok(undefined));
		expect(w.asked).toHaveLength(2);
	});

	test('a quote the user never wrote is sent back once, then grading fails', async () => {
		const forged = grade(2, 'handles negative numbers');
		const w = await submitted([questions(), forged, forged]);
		await answered(w);
		await gradeAttempt(w.deps, w.job, never);
		expect((await view(w.deps, w.userId, w.goalId)).state).toBe('grading_failed');
		expect(w.asked[2]!.messages.at(-1)!.content).toContain('not the learner');
	});

	test('a provider that keeps forging quotes counts as failed: the fallback grades', async () => {
		const forged = grade(2, 'handles negative numbers');
		const w = await submitted([questions(), forged, forged, grade(2)]);
		await answered(w);
		await gradeAttempt(w.deps, w.job, never);
		expect(await view(w.deps, w.userId, w.goalId)).toMatchObject({
			state: 'passed',
			provider: 'fallback',
		});
		// The fallback starts clean: it is not told about the primary's answer.
		expect(w.asked[3]!.provider).toBe('fallback');
		expect(w.asked[3]!.messages.some((m) => m.role === 'assistant')).toBe(false);
	});

	test('a grade missing a criterion is never kept as a partial result', async () => {
		const partial = { criteria: grade(2).criteria.slice(1) };
		const w = await submitted([questions(), partial, partial]);
		await answered(w);
		await gradeAttempt(w.deps, w.job, never);
		const a = await view(w.deps, w.userId, w.goalId);
		expect(a.state).toBe('grading_failed');
		expect(a.result).toBeUndefined();
	});

	test('no provider grades: grading_failed, and a regrade goes back to grading', async () => {
		const w = await submitted([questions(), undefined]);
		await answered(w);
		await gradeAttempt(w.deps, w.job, never);
		expect((await view(w.deps, w.userId, w.goalId)).state).toBe('grading_failed');
		const again = await regradeAttempt(w.deps, { userId: w.userId, attemptId: w.attemptId }, never);
		expect(again.ok && again.value.state).toBe('grading');
	});

	test('no provider for follow-ups: grading_failed, and a regrade asks again', async () => {
		const w = await submitted([undefined]);
		await writeFollowups(w.deps, w.job, never);
		expect((await view(w.deps, w.userId, w.goalId)).state).toBe('grading_failed');
		const again = await regradeAttempt(w.deps, { userId: w.userId, attemptId: w.attemptId }, never);
		expect(again.ok && again.value.state).toBe('asking');
		expect(await outboxOf(w.attemptId)).toContainEqual({
			key: `trial.followups:${w.attemptId}`,
			type: 'trial.followups',
		});
	});

	test('AI turned off after hand-in: the job sends nothing and the attempt can be scored or dropped', async () => {
		const w = await submitted([questions()]);
		const off = { ...w.deps, llm: { ...w.deps.llm, enabled: false } };
		await writeFollowups(off, w.job, never);
		expect((await view(w.deps, w.userId, w.goalId)).state).toBe('grading_failed');
		expect(w.asked).toHaveLength(0);
	});

	test('an attempt left answering when AI goes off can be discarded', async () => {
		const w = await submitted([questions()]);
		await writeFollowups(w.deps, w.job, never);
		expect((await view(w.deps, w.userId, w.goalId)).state).toBe('answering');
		const off = { ...w.deps, llm: { ...w.deps.llm, enabled: false } };
		const gone = await discardAttempt(off, { userId: w.userId, attemptId: w.attemptId }, never);
		expect(gone.ok).toBe(true);
	});

	test('submitted past the limit is not yet, over time, even when every criterion is met', async () => {
		const w = await submitted([questions(), grade(2)], { ...trial, timeLimitMin: 30 });
		await owner.sql`update trial_attempt set started_at = submitted_at - interval '31 minutes' where id = ${w.attemptId}`;
		await answered(w);
		await gradeAttempt(w.deps, w.job, never);
		const a = await view(w.deps, w.userId, w.goalId);
		expect(a).toMatchObject({
			state: 'not_yet',
			result: { score: 100, passed: false, overTime: true, practise: ['Duplicates in the input'] },
		});
	});

	afterAll(async () => {
		// Only this file's rows: the outbox is shared with anything else running.
		const ids = `{${made.join(',')}}`;
		await owner.sql`delete from outbox where (payload->>'attemptId')::uuid = any(${ids}::uuid[])`;
	});
});
