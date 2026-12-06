// What a revision changes, counted the way the engine's RevisionValidation counts it
// (engine/src/Tsundoku.Engine/Revision.cs), so the budget shown is the one the server enforces.
import type { Activity, Curriculum, Milestone } from './curriculum.ts';

/** Revision.cs's `MaxChanged` for a running goal: the share of remaining activities that may change. */
export const REVISION_MAX_RATIO = 0.3;

export type ActivityChange = {
	id: string;
	kind: 'added' | 'removed' | 'changed';
	before?: Activity;
	after?: Activity;
	/** The milestone's title: the new one, or the old one for a removed activity. */
	milestone: string;
};

export type RevisionDiff = { changes: ActivityChange[]; remaining: number; changed: number };

type Placed = { activity: Activity; milestone: Milestone };

/** How many of `remaining` may change; the engine refuses more than ratio × remaining. */
export function allowedChanges(remaining: number): number {
	return Math.floor(REVISION_MAX_RATIO * remaining);
}

function pastCount(milestones: Milestone[], used: number): number {
	let end = 0;
	let count = 0;
	for (const m of milestones) {
		end += m.days;
		if (end > used) break;
		count++;
	}
	return count;
}

function collect(milestones: Milestone[], into: Map<string, Placed>) {
	for (const milestone of milestones)
		for (const activity of milestone.activities) into.set(activity.id, { activity, milestone });
}

function weekdays(a: Activity): string {
	return a.cadence.kind === 'weekly' ? [...a.cadence.weekdays].sort().join(',') : 'daily';
}

function same(a: Placed, b: Placed): boolean {
	const x = a.activity;
	const y = b.activity;
	return (
		a.milestone.id === b.milestone.id &&
		a.milestone.days === b.milestone.days &&
		x.name === y.name &&
		x.unit === y.unit &&
		x.floor === y.floor &&
		x.stretch === y.stretch &&
		(x.deliverable ?? '') === (y.deliverable ?? '') &&
		weekdays(x) === weekdays(y)
	);
}

export function revisionDiff(
	current: Curriculum,
	proposal: Curriculum,
	activeDaysUsed: number,
): RevisionDiff {
	const before = new Map<string, Placed>();
	const after = new Map<string, Placed>();
	for (const area of current.areas) {
		const next = proposal.areas.find((a) => a.id === area.id);
		if (!next) continue; // a missing area is the curriculum check's finding
		const past = pastCount(area.milestones, activeDaysUsed);
		collect(area.milestones.slice(past), before);
		collect(next.milestones.slice(past), after);
	}

	const changes: ActivityChange[] = [];
	for (const [id, was] of before) {
		const now = after.get(id);
		if (!now)
			changes.push({ id, kind: 'removed', before: was.activity, milestone: was.milestone.title });
		else if (!same(was, now))
			changes.push({
				id,
				kind: 'changed',
				before: was.activity,
				after: now.activity,
				milestone: now.milestone.title,
			});
	}
	for (const [id, now] of after)
		if (!before.has(id))
			changes.push({ id, kind: 'added', after: now.activity, milestone: now.milestone.title });

	return { changes, remaining: before.size, changed: changes.length };
}
