import { describe, expect, it } from 'vitest';
import type { TrialAttemptView_Serialize, TrialMilestone_Serialize } from './bindings.ts';
import {
	afterExplain,
	answerSlots,
	isAiOff,
	remainingSeconds,
	step,
	timerShown,
	trialStatus,
} from './trial.ts';

const attempt = (state: string, over: Partial<TrialAttemptView_Serialize> = {}) =>
	({
		id: state,
		goalId: 'g',
		milestoneId: 'm',
		state,
		rubric: { task: 't', evidence: 'text', criteria: ['c'] },
		explanation: '',
		evidence: null,
		followups: [],
		result: null,
		selfScored: false,
		provider: null,
		startedAt: '2026-12-07T10:00:00.000Z',
		submittedAt: null,
		deadline: null,
		...over,
	}) as TrialAttemptView_Serialize;

const milestone = (attempts: TrialAttemptView_Serialize[], started = true) =>
	({
		milestoneId: 'm',
		title: 'Two pointers',
		trial: { task: 't', evidence: 'text', criteria: ['c'] },
		helpCount: 0,
		started,
		attempts,
	}) as TrialMilestone_Serialize;

describe('remainingSeconds', () => {
	const deadline = '2026-12-07T10:30:00.000Z';
	const at = (iso: string) => Date.parse(iso);
	it('is undefined when untimed', () => {
		expect(remainingSeconds(undefined, at('2026-12-07T10:00:00Z'))).toBeUndefined();
		expect(remainingSeconds(null, at('2026-12-07T10:00:00Z'))).toBeUndefined();
	});
	it('counts down and floors at 0', () => {
		expect(remainingSeconds(deadline, at('2026-12-07T10:26:00Z'))).toBe(240);
		expect(remainingSeconds(deadline, at('2026-12-07T10:29:59.500Z'))).toBe(0);
		expect(remainingSeconds(deadline, at('2026-12-07T11:00:00Z'))).toBe(0);
	});
});

describe('trialStatus', () => {
	it('is passed when any attempt passed, even if a later one is not yet', () => {
		expect(trialStatus(milestone([attempt('not_yet'), attempt('passed')]))).toBe('passed');
	});
	it('says self-scored when the pass was self-scored', () => {
		expect(trialStatus(milestone([attempt('passed', { selfScored: true })]))).toBe('self_scored');
	});
	it('reads the newest attempt otherwise', () => {
		expect(trialStatus(milestone([], false))).toBe('not_started');
		expect(trialStatus(milestone([]))).toBe('ready');
		expect(trialStatus(milestone([attempt('answering'), attempt('not_yet')]))).toBe('open');
		expect(trialStatus(milestone([attempt('not_yet')]))).toBe('not_yet');
	});
});

describe('step', () => {
	it('maps each state to its screen', () => {
		expect(step(undefined, 'available')).toBe('brief');
		expect(step(attempt('drafting'), 'available')).toBe('explain');
		expect(step(attempt('asking'), 'available')).toBe('waiting');
		expect(step(attempt('grading'), 'available')).toBe('waiting');
		expect(step(attempt('answering'), 'available')).toBe('answer');
		expect(step(attempt('passed'), 'available')).toBe('result');
		expect(step(attempt('not_yet'), 'off')).toBe('result');
		expect(step(attempt('grading_failed'), 'available')).toBe('failed');
	});
	it('goes to self-scoring after explain when AI is off, never to waiting', () => {
		expect(afterExplain('off')).toBe('self_score');
		expect(afterExplain('available')).toBe('submit');
	});
});

describe('the fixes from review', () => {
	it('reads the server refusing help with AI off, under either code', () => {
		expect(
			isAiOff({ kind: 'api', status: 409, code: 'planner.ai_off', detail: '', issues: [] }),
		).toBe(true);
		expect(
			isAiOff({ kind: 'api', status: 409, code: 'trials.ai_grading', detail: '', issues: [] }),
		).toBe(true);
		expect(isAiOff({ kind: 'offline' })).toBe(false);
	});
	it('gives one answer slot per question, keeping what was typed', () => {
		const a = attempt('answering', {
			followups: [
				{ question: 'one', answer: null },
				{ question: 'two', answer: null },
			],
		});
		expect(answerSlots(a, [])).toEqual(['', '']);
		expect(answerSlots(a, ['typed'])).toEqual(['typed', '']);
	});
	it('shows the clock only while explaining', () => {
		expect(timerShown('explain')).toBe(true);
		expect(timerShown('answer')).toBe(false);
		expect(timerShown('score')).toBe(false);
	});
	it('a drafting attempt already handed in is waiting for its self-score', () => {
		expect(step(attempt('drafting', { submittedAt: '2026-12-07T10:20:00.000Z' }), 'off')).toBe(
			'score',
		);
	});
});
