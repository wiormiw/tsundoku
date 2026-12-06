import { describe, expect, it } from 'vitest';
import type { GoalDay, StateView } from './bindings.ts';
import { addDays, pace } from './pace.ts';

const goal = { startDate: '2026-09-01', rangeActiveDays: 200 };

function days(...runs: [GoalDay['status'], number][]): GoalDay[] {
	const out: GoalDay[] = [];
	for (const [status, n] of runs)
		for (let i = 0; i < n; i++)
			out.push({ date: addDays('2026-11-01', out.length), status, k: null });
	return out;
}

function state(history: GoalDay[], remaining = 100): StateView {
	return {
		phase: 'running',
		today: '2026-12-07',
		endDate: '2027-03-16',
		activeDaysUsed: 200 - remaining,
		activeDaysTotal: 200,
		days: history,
		required: [],
		offlineToday: false,
		markedOffline: [],
		debt: [],
		areas: [],
		allowance: [],
		bankruptcies: [],
	};
}

describe('pace', () => {
	it('waits for 7 closed days', () => {
		const p = pace(goal, state(days(['met', 6])));
		expect(p).toMatchObject({ kind: 'young', daysUntilForecast: 1, plannedEnd: '2027-03-19' });
	});

	it('at full pace projects the end date', () => {
		const p = pace(goal, state(days(['met', 30])));
		expect(p).toMatchObject({ kind: 'forecast', rate: 1, projectedEnd: '2027-03-16' });
	});

	it('at half pace takes twice as long', () => {
		const p = pace(goal, state(days(['met', 15], ['short', 15])));
		expect(p).toMatchObject({ kind: 'forecast', rate: 0.5, projectedEnd: '2027-06-24' });
	});

	it('does not count offline days against you', () => {
		expect(pace(goal, state(days(['met', 20], ['offline', 10])))).toMatchObject({ rate: 1 });
	});

	it('survives a month offline', () => {
		expect(pace(goal, state(days(['offline', 30])))).toMatchObject({ rate: 1 });
	});

	it('stays finite at zero', () => {
		const p = pace(goal, state(days(['missed', 30])));
		expect(p).toMatchObject({
			kind: 'forecast',
			rate: 0,
			projectedEnd: addDays('2026-12-07', 1999),
		});
	});

	it('reads only the last 30 days', () => {
		expect(pace(goal, state(days(['missed', 40], ['met', 30])))).toMatchObject({ rate: 1 });
	});

	it('says behind as positive days', () => {
		const behind = pace(goal, state(days(['met', 15], ['short', 15])));
		const ahead = pace({ ...goal, rangeActiveDays: 300 }, state(days(['met', 30])));
		expect(behind.kind === 'forecast' && behind.daysVsPlan).toBe(97);
		expect(ahead.kind === 'forecast' && ahead.daysVsPlan).toBeLessThan(0);
	});
});
