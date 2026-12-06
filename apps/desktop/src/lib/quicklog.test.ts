import { describe, expect, it } from 'vitest';
import { filterActivities, parseAmount } from './quicklog.ts';

describe('parseAmount', () => {
	it('reads either decimal mark and trims', () => {
		expect(parseAmount('2,5')).toBe(2.5);
		expect(parseAmount(' 12 ')).toBe(12);
	});
	it('refuses negatives, blanks and words', () => {
		expect(parseAmount('-1')).toBeNull();
		expect(parseAmount('')).toBeNull();
		expect(parseAmount('abc')).toBeNull();
		expect(parseAmount('1e3')).toBeNull();
	});
});

describe('filterActivities', () => {
	const items = [
		{ goalTitle: 'Backend', name: 'Read DDIA' },
		{ goalTitle: 'Japanese', name: 'Graded readers' },
	];
	it('matches the activity name, any case', () => {
		expect(filterActivities(items, 'ddia')).toEqual([items[0]]);
	});
	it('matches the goal title too', () => {
		expect(filterActivities(items, 'japan')).toEqual([items[1]]);
	});
	it('keeps everything for an empty query', () => {
		expect(filterActivities(items, '  ')).toEqual(items);
	});
});
