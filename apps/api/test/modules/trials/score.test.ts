import { describe, expect, test } from 'bun:test';
import type { CriterionResult, Trial } from '@tsundoku/contracts';
import { isOverTime, rubricCriteria, scoreResult } from '#src/modules/trials/use-cases/score.ts';

const scored = (...scores: (0 | 1 | 2)[]): CriterionResult[] =>
	scores.map((score, i) => ({ criterion: `c${i}`, score, reason: 'r' }));
const plain = { passMark: 70, overTime: false, practise: [] };

describe('scoreResult', () => {
	test('all met is 100 and passes', () => {
		expect(scoreResult(scored(2, 2, 2, 2, 2), plain)).toMatchObject({ score: 100, passed: true });
	});
	test('round(100 * sum / (2 * count))', () => {
		expect(scoreResult(scored(2, 2, 2, 1, 1), plain)).toMatchObject({ score: 80, passed: true });
		expect(scoreResult(scored(2, 2, 1), plain).score).toBe(Math.round((100 * 5) / 6));
	});
	test('a zero fails the pass whatever the score', () => {
		expect(scoreResult(scored(2, 2, 2, 2, 0), plain)).toMatchObject({ score: 80, passed: false });
	});
	test('below the mark is not yet', () => {
		expect(scoreResult(scored(1, 1, 1, 1), plain)).toMatchObject({ score: 50, passed: false });
	});
	test('the mark itself passes', () => {
		expect(scoreResult(scored(2, 2, 2, 1, 1), { ...plain, passMark: 80 }).passed).toBe(true);
	});
	test('over time is not yet even when every criterion is met', () => {
		expect(scoreResult(scored(2, 2, 2), { ...plain, overTime: true })).toMatchObject({
			score: 100,
			passed: false,
			overTime: true,
		});
	});
	test('practise lines are kept only when not passed', () => {
		const practise = ['Duplicates'];
		expect(scoreResult(scored(1, 1), { ...plain, practise }).practise).toEqual(practise);
		expect(scoreResult(scored(2, 2), { ...plain, practise }).practise).toEqual([]);
	});
});

const trial: Trial = { task: 't', evidence: 'text', criteria: ['own one', 'own two'] };

test('rubricCriteria: the fixed four, then the trial own; self-scored leaves out follow-ups', () => {
	expect(rubricCriteria(trial, false)).toEqual([
		'correct',
		'complete',
		'limits',
		'follow-ups',
		'own one',
		'own two',
	]);
	expect(rubricCriteria(trial, true)).toEqual([
		'correct',
		'complete',
		'limits',
		'own one',
		'own two',
	]);
});

test('isOverTime: past the limit by a second, measured on the server stamps', () => {
	const startedAt = new Date('2026-12-07T10:00:00Z');
	const timed = { ...trial, timeLimitMin: 30 };
	const at = (iso: string) => ({ startedAt, submittedAt: new Date(iso), rubric: timed });
	expect(isOverTime(at('2026-12-07T10:30:01Z'))).toBe(true);
	expect(isOverTime(at('2026-12-07T10:29:59Z'))).toBe(false);
	expect(isOverTime(at('2026-12-07T10:30:00Z'))).toBe(false);
	expect(
		isOverTime({ startedAt, submittedAt: new Date('2026-12-08T00:00:00Z'), rubric: trial }),
	).toBe(false);
});
