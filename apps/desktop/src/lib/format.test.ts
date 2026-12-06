import { describe, expect, it } from 'vitest';
import { ago, amount, shortDate } from './format.ts';

describe('ago', () => {
	const now = new Date('2026-12-07T10:00:00Z');
	it('reads like a person', () => {
		expect(ago('2026-12-07T09:59:30Z', now)).toBe('just now');
		expect(ago('2026-12-07T09:58:00Z', now)).toBe('2 min ago');
		expect(ago('2026-12-07T07:00:00Z', now)).toBe('3 h ago');
		expect(ago('2026-12-06T09:00:00Z', now)).toBe('1 day ago');
		expect(ago('2026-12-04T09:00:00Z', now)).toBe('3 days ago');
	});
});

describe('amount', () => {
	it('names the unit, singular when one', () => {
		expect(amount(20, 'pages')).toBe('20 pages');
		expect(amount(1, 'sessions')).toBe('1 session');
		expect(amount(1, 'minutes')).toBe('1 minute');
		expect(amount(2.5, 'minutes')).toBe('2.5 minutes');
		expect(amount(1, 'done')).toBe('done');
		expect(amount(0, 'done')).toBe('not done');
		expect(amount(3, 'count')).toBe('3');
	});
});

describe('shortDate', () => {
	it('drops the year when it is this year', () => {
		expect(shortDate('2026-05-14', 2026)).toBe('14 May');
		expect(shortDate('2028-03-21', 2026)).toBe('21 March 2028');
	});
});
