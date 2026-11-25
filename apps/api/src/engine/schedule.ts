import type { Activity, Area, Curriculum, Milestone } from '@tsundoku/contracts';

/** An activity due on a day, with the area and milestone it belongs to. */
export interface DueActivity {
	areaId: string;
	activity: Activity;
	milestoneId: string;
}

/** The milestone covering active day `k` (0-based), or undefined past the last one. */
export function milestoneAt(area: Area, k: number): Milestone | undefined {
	let start = 0;
	for (const milestone of area.milestones) {
		if (k < start + milestone.days) return milestone;
		start += milestone.days;
	}
	return undefined;
}

/** Activities due on `date`, the day with active-day number `k`: in the milestone and on cadence. */
export function dueActivities(
	curriculum: Curriculum,
	k: number,
	date: Temporal.PlainDate,
): DueActivity[] {
	const due: DueActivity[] = [];
	for (const area of curriculum.areas) {
		const milestone = milestoneAt(area, k);
		if (milestone === undefined) continue;
		for (const activity of milestone.activities) {
			const { cadence } = activity;
			if (cadence.kind === 'daily' || cadence.weekdays.includes(date.dayOfWeek)) {
				due.push({ areaId: area.id, activity, milestoneId: milestone.id });
			}
		}
	}
	return due;
}

/** A floor times a replan scale, rounded up and at least 1; the epsilon absorbs float noise. */
export function scaledFloor(floor: number, scale: number): number {
	return Math.max(1, Math.ceil(floor * scale - 1e-9));
}
