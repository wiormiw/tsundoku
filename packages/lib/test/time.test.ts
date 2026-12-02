import { expect, test } from 'bun:test';
import {
	fixedClock,
	fromDate,
	isBefore,
	isBeforeLocalMidnight,
	localDate,
	toDate,
} from '@tsundoku/lib/time';

test('instants round-trip through Date at millisecond precision', () => {
	const at = fixedClock('2026-06-01T12:00:00.123Z').now();
	expect(fromDate(toDate(at)).equals(at)).toBe(true);
	expect(isBefore(at, at.add({ seconds: 1 }))).toBe(true);
});

test('localDate rolls over at local midnight', () => {
	expect(localDate('2026-03-01T16:59:59Z', 'Asia/Jakarta').toString()).toBe('2026-03-01');
	expect(localDate('2026-03-01T17:00:00Z', 'Asia/Jakarta').toString()).toBe('2026-03-02');
});

test('isBeforeLocalMidnight is the deadline for a mark on a date', () => {
	const day = Temporal.PlainDate.from('2026-03-02');
	expect(isBeforeLocalMidnight('2026-03-01T16:59:59Z', day, 'Asia/Jakarta')).toBe(true);
	expect(isBeforeLocalMidnight('2026-03-01T17:00:00Z', day, 'Asia/Jakarta')).toBe(false);
});
