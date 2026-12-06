import { describe, expect, it } from 'vitest';
import { weeklyShowUp } from './stats.ts';

const day = (date: string, status: string) => ({ date, status, k: null });

describe('weeklyShowUp', () => {
	it('groups closed days by Monday-first week and rates met over counted days', () => {
		const weeks = weeklyShowUp([
			day('2026-11-30', 'met'), // Monday
			day('2026-12-01', 'short'),
			day('2026-12-02', 'offline'), // not counted
			day('2026-12-06', 'met'), // Sunday, same week
			day('2026-12-07', 'missed'), // next Monday
		]);
		expect(weeks).toEqual([
			{ week: '2026-11-30', rate: 2 / 3 },
			{ week: '2026-12-07', rate: 0 },
		]);
	});
	it('leaves out a week with nothing counted', () => {
		expect(weeklyShowUp([day('2026-12-02', 'offline'), day('2026-12-03', 'skipped')])).toEqual([]);
	});
});
