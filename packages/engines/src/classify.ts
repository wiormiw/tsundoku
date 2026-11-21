import type { DayStatus } from '@tsundoku/contracts';

/** A due activity's floor on a day, already scaled by its area's replan scale. */
export interface DueFloor {
	areaId: string;
	activityId: string;
	floor: number;
}

export interface ClassifyInput {
	/** The net offline mark for the day, honouring the deadline. */
	marked: boolean;
	/** Whether the month's allowance has room for one more offline or skipped day. */
	hasRoom: boolean;
	/** Amounts logged on the day by activity; undefined when nothing was logged. */
	logged: ReadonlyMap<string, number> | undefined;
	due: readonly DueFloor[];
}

/** The status of a closed day in a running goal (fold-semantics 3). */
export function classifyDay(input: ClassifyInput): Exclude<DayStatus, 'retrospective'> {
	if (input.marked && input.hasRoom) return 'offline';
	if (input.logged === undefined) return input.hasRoom ? 'skipped' : 'missed';
	const met = input.due.every(
		({ activityId, floor }) => (input.logged?.get(activityId) ?? 0) >= floor,
	);
	return met ? 'met' : 'short';
}
