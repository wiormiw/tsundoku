// A month of a goal's days, as the calendar draws it: whole weeks, Monday first.
import type { StateView } from './bindings.ts';
import { addDays } from './pace.ts';

export type CellStatus =
	| 'met'
	| 'short'
	| 'offline'
	| 'skipped'
	| 'missed'
	| 'retrospective'
	| 'today'
	| 'markedOffline'
	| 'future'
	| null;

export type CalendarCell = {
	date: string;
	inMonth: boolean;
	status: CellStatus;
	/** A day after today and within the goal can be marked or unmarked OFFLINE. */
	markable: boolean;
};

/** `YYYY-MM` moved by `by` months. */
export function shiftMonth(month: string, by: number): string {
	const [y, m] = month.split('-').map(Number);
	const index = (y ?? 0) * 12 + ((m ?? 1) - 1) + by;
	return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

export function monthGrid(month: string, state: StateView): CalendarCell[] {
	const first = `${month}-01`;
	const weekday = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
	const last = addDays(`${shiftMonth(month, 1)}-01`, -1);
	const trailing = 6 - ((new Date(`${last}T00:00:00Z`).getUTCDay() + 6) % 7);
	const closed = new Map(state.days.map((d) => [d.date, d.status as CellStatus]));
	const marked = new Set(state.markedOffline);

	const cells: CalendarCell[] = [];
	for (
		let date = addDays(first, -weekday);
		date <= addDays(last, trailing);
		date = addDays(date, 1)
	) {
		const future = date > state.today;
		let status: CellStatus = closed.get(date) ?? null;
		if (date === state.today) status = 'today';
		else if (marked.has(date)) status = 'markedOffline';
		else if (future && date <= state.endDate) status = 'future';
		cells.push({
			date,
			inMonth: date.startsWith(month),
			status,
			markable: future && date <= state.endDate,
		});
	}
	return cells;
}
