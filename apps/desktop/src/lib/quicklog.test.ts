import { describe, expect, it } from 'vitest';
import { enterAction, filterActivities, parseAmount } from './quicklog.ts';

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

describe('enterAction', () => {
	it('logs the typed amount, comma or not', () => {
		expect(enterAction('2,5', 10, false)).toEqual({ log: 2.5 });
	});
	it('logs what is left on an empty Enter', () => {
		expect(enterAction('  ', 12, false)).toEqual({ log: 12 });
	});
	it('logs nothing when the floor is met', () => {
		expect(enterAction('', 0, false)).toEqual({ say: 'Floor met' });
	});
	it('refuses words', () => {
		expect(enterAction('abc', 12, false)).toEqual({ say: 'Type a positive number', failed: true });
	});
	it("asks for an amount while the figures are yesterday's", () => {
		expect(enterAction('', 12, true)).toEqual({
			say: "Today's figures arrive with the next sync. Type an amount",
			failed: true,
		});
		expect(enterAction('3', 12, true)).toEqual({ log: 3 });
	});
});
