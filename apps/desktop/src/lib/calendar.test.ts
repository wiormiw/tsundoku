import { describe, expect, it } from 'vitest';
import type { StateView } from './bindings.ts';
import { monthGrid, shiftMonth } from './calendar.ts';

const state: StateView = {
	phase: 'running',
	today: '2026-12-07',
	endDate: '2027-03-16',
	activeDaysUsed: 3,
	activeDaysTotal: 100,
	days: [
		{ date: '2026-12-05', status: 'met', k: 1 },
		{ date: '2026-12-06', status: 'short', k: 2 },
	],
	required: [],
	offlineToday: false,
	markedOffline: ['2026-12-09'],
	debt: [],
	areas: [],
	allowance: [],
	bankruptcies: [],
};

describe('monthGrid', () => {
	const grid = monthGrid('2026-12', state);
	const cell = (date: string) => grid.find((c) => c.date === date);

	it('runs Monday to Sunday over whole weeks', () => {
		expect(grid[0]?.date).toBe('2026-11-30');
		expect(grid.at(-1)?.date).toBe('2027-01-03');
		expect(grid.length % 7).toBe(0);
		expect(cell('2026-11-30')?.inMonth).toBe(false);
	});

	it('carries what each day was', () => {
		expect(cell('2026-12-05')?.status).toBe('met');
		expect(cell('2026-12-06')?.status).toBe('short');
		expect(cell('2026-12-07')?.status).toBe('today');
		expect(cell('2026-12-09')?.status).toBe('markedOffline');
		expect(cell('2026-12-10')?.status).toBe('future');
		expect(cell('2026-12-01')?.status).toBe(null);
	});

	it('lets only days after today be marked, up to the end date', () => {
		expect(cell('2026-12-09')?.markable).toBe(true);
		expect(cell('2026-12-08')?.markable).toBe(true);
		expect(cell('2026-12-07')?.markable).toBe(false);
		expect(cell('2026-12-06')?.markable).toBe(false);
		expect(monthGrid('2027-03', state).find((c) => c.date === '2027-03-17')?.markable).toBe(false);
	});
});

describe('shiftMonth', () => {
	it('crosses years', () => {
		expect(shiftMonth('2026-12', 1)).toBe('2027-01');
		expect(shiftMonth('2027-01', -1)).toBe('2026-12');
	});
});
