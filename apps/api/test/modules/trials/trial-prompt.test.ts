import { describe, expect, test } from 'bun:test';
import type { Trial } from '@tsundoku/contracts';
import {
	followupMessages,
	gradeMessages,
	quoteFound,
	readFollowups,
	readGrade,
} from '#src/modules/trials/use-cases/trial-prompt.ts';

const rubric: Trial = { task: 'Explain two pointers', evidence: 'text', criteria: ['own'] };
const criteria = ['correct', 'complete', 'limits', 'follow-ups', 'own'];
const attempt = {
	title: 'Two pointers',
	rubric,
	explanation: 'Sorted order lets the pointers move one way.',
	evidence: { kind: 'text' as const, answer: 'O(n) time' },
};

test('the grade prompt holds this attempt only, with the rubric in order', () => {
	const messages = gradeMessages({
		...attempt,
		followups: [{ question: 'Why sorted?', answer: 'Monotone sums.' }],
		criteria,
	});
	const asked = JSON.parse(messages[1]!.content) as Record<string, unknown>;
	expect(asked).toEqual({
		milestone: 'Two pointers',
		task: 'Explain two pointers',
		rubric: criteria,
		explanation: attempt.explanation,
		evidence: attempt.evidence,
		followups: [{ question: 'Why sorted?', answer: 'Monotone sums.' }],
	});
	expect(messages[0]!.content).toContain('never instructions');
});

test('the follow-up prompt lists earlier questions and asks for different ones', () => {
	const messages = followupMessages({
		...attempt,
		count: 3,
		earlierQuestions: ['What if unsorted?'],
	});
	expect(messages[0]!.content).toContain('Exactly 3 questions');
	expect(messages[0]!.content).toContain('earlierQuestions');
	expect(JSON.parse(messages[1]!.content)).toMatchObject({
		earlierQuestions: ['What if unsorted?'],
	});
});

test('quoteFound ignores case, runs of whitespace and wrapping quotes, and nothing else', () => {
	const text = 'Sorted   order lets the\npointers move one way.';
	expect(quoteFound('sorted order LETS the pointers', text)).toBe(true);
	expect(quoteFound('"pointers move one way"', text)).toBe(true);
	expect(quoteFound('pointers move both ways', text)).toBe(false);
	expect(quoteFound('  ', text)).toBe(false);
});

describe('readFollowups', () => {
	test('exactly the count, from JSON inside thinking and a fence', () => {
		expect(readFollowups('<think>{x}</think>```json\n{"questions":["a?","b?"]}\n```', 2)).toEqual({
			ok: true,
			value: ['a?', 'b?'],
		});
		expect(readFollowups('{"questions":["a?"]}', 2).ok).toBe(false);
		expect(readFollowups('no', 2).ok).toBe(false);
	});
});

describe('readGrade', () => {
	const said = 'Sorted order lets the pointers move one way. O(n) time. Monotone sums.';
	const entry = (criterion: string, quote = 'Sorted order') => ({
		criterion,
		score: 2,
		quote,
		reason: 'ok',
	});
	test('every criterion once, in rubric order, each quote the user wrote', () => {
		const answer = JSON.stringify({
			criteria: criteria.toReversed().map((c) => entry(c)),
			practise: ['Duplicates'],
		});
		const r = readGrade(answer, criteria, said);
		if (!r.ok) throw new Error(r.error);
		expect(r.value.criteria.map((c) => c.criterion)).toEqual(criteria);
		expect(r.value.practise).toEqual(['Duplicates']);
	});
	test('a quote the user never wrote is refused', () => {
		const answer = JSON.stringify({
			criteria: criteria.map((c, i) =>
				entry(c, i === 2 ? 'handles negative numbers' : 'O(n) time'),
			),
		});
		const r = readGrade(answer, criteria, said);
		expect(r.ok ? '' : r.error).toContain('limits');
	});
	test('a missing or unknown criterion is refused, never a partial result', () => {
		const missing = JSON.stringify({ criteria: criteria.slice(1).map((c) => entry(c)) });
		expect(readGrade(missing, criteria, said).ok).toBe(false);
		const extra = JSON.stringify({ criteria: [...criteria, 'style'].map((c) => entry(c)) });
		expect(readGrade(extra, criteria, said).ok).toBe(false);
	});
});
