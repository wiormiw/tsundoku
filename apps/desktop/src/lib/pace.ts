// The pace forecast: at the rate you actually show up, when does this goal end, against the date
// it promised on day one? Computed here because only the screens show it; the server's `endDate`
// already moves with OFFLINE and skipped days, so it is the floor, not the forecast.
import type { StateView } from './bindings.ts';

export type Pace =
	| { kind: 'young'; plannedEnd: string; daysUntilForecast: number }
	| {
			kind: 'forecast';
			plannedEnd: string;
			projectedEnd: string;
			rate: number;
			daysVsPlan: number;
	  };

const WINDOW = 30;
const MIN_HISTORY = 7;
// A zero rate would project forever; this caps it at 20 times the remaining span.
const MIN_RATE = 0.05;
const DAY_MS = 86_400_000;

function toTime(iso: string): number {
	return Date.parse(`${iso}T00:00:00Z`);
}

export function addDays(iso: string, days: number): string {
	return new Date(toTime(iso) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
	return Math.round((toTime(to) - toTime(from)) / DAY_MS);
}

export function pace(goal: { startDate: string; rangeActiveDays: number }, state: StateView): Pace {
	const plannedEnd = addDays(goal.startDate, goal.rangeActiveDays - 1);
	const recent = state.days.slice(-WINDOW);
	if (recent.length < MIN_HISTORY)
		return { kind: 'young', plannedEnd, daysUntilForecast: MIN_HISTORY - recent.length };

	const counted = recent.filter((d) => d.status !== 'offline');
	const met = counted.filter((d) => d.status === 'met').length;
	// No counted day is no evidence against the plan.
	const rate = counted.length === 0 ? 1 : met / counted.length;
	const remaining = state.activeDaysTotal - state.activeDaysUsed;
	const projected = addDays(state.today, Math.ceil(remaining / Math.max(rate, MIN_RATE)) - 1);
	const projectedEnd = projected < state.endDate ? state.endDate : projected;
	return {
		kind: 'forecast',
		plannedEnd,
		projectedEnd,
		rate,
		daysVsPlan: daysBetween(plannedEnd, projectedEnd),
	};
}
