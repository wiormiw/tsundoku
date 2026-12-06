// Show-up per week, for the Stats line: met days over the days that counted (offline and skipped
// days ask nothing, so they are left out).
import type { GoalDay } from './bindings.ts';
import { addDays } from './pace.ts';

export type WeekRate = { week: string; rate: number };

export function weeklyShowUp(days: Pick<GoalDay, 'date' | 'status'>[]): WeekRate[] {
	const weeks = new Map<string, { met: number; counted: number }>();
	for (const day of days) {
		if (day.status === 'offline' || day.status === 'skipped') continue;
		const weekday = (new Date(`${day.date}T00:00:00Z`).getUTCDay() + 6) % 7;
		const week = addDays(day.date, -weekday);
		const tally = weeks.get(week) ?? { met: 0, counted: 0 };
		tally.counted += 1;
		if (day.status === 'met') tally.met += 1;
		weeks.set(week, tally);
	}
	return [...weeks]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([week, { met, counted }]) => ({ week, rate: met / counted }));
}
