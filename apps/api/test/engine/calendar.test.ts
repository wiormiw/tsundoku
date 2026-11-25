import { expect, test } from 'bun:test';
import { allowanceCap, isBeforeLocalMidnight, localDate, monthKey } from '#src/engine/calendar.ts';

const JAKARTA = 'Asia/Jakarta';

test('localDate rolls over at local midnight', () => {
	expect(localDate('2026-03-01T16:59:59Z', JAKARTA).toString()).toBe('2026-03-01');
	expect(localDate('2026-03-01T17:00:00Z', JAKARTA).toString()).toBe('2026-03-02');
});

test('isBeforeLocalMidnight is the deadline for a mark on a date', () => {
	const day = Temporal.PlainDate.from('2026-03-02');
	expect(isBeforeLocalMidnight('2026-03-01T16:59:59Z', day, JAKARTA)).toBe(true);
	expect(isBeforeLocalMidnight('2026-03-01T17:00:00Z', day, JAKARTA)).toBe(false);
	expect(isBeforeLocalMidnight('2026-03-02T05:00:00Z', day, JAKARTA)).toBe(false);
});

test('monthKey is YYYY-MM', () => {
	expect(monthKey(Temporal.PlainDate.from('2026-02-09'))).toBe('2026-02');
	expect(monthKey(Temporal.PlainDate.from('2026-11-30'))).toBe('2026-11');
});

test('allowanceCap is a third of the month, bounded by the goal cap', () => {
	expect(allowanceCap(Temporal.PlainDate.from('2026-02-10'), undefined)).toBe(9);
	expect(allowanceCap(Temporal.PlainDate.from('2026-04-10'), undefined)).toBe(10);
	expect(allowanceCap(Temporal.PlainDate.from('2026-03-10'), undefined)).toBe(10);
	expect(allowanceCap(Temporal.PlainDate.from('2026-03-10'), 4)).toBe(4);
	expect(allowanceCap(Temporal.PlainDate.from('2026-03-10'), 40)).toBe(10);
});
