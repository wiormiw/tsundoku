import { expect, test } from 'bun:test';
import type { Activity, Area, Curriculum } from '@tsundoku/contracts';
import { dueActivities, milestoneAt, scaledFloor } from '#src/engine/schedule.ts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const activity = (n: number, cadence: Activity['cadence']): Activity => ({
	id: id(n),
	name: `a${n}`,
	unit: 'reps',
	floor: 5,
	stretch: 8,
	cadence,
});

const area: Area = {
	id: id(1),
	name: 'area',
	milestones: [
		{ id: id(2), title: 'one', days: 3, activities: [activity(10, { kind: 'daily' })] },
		{ id: id(3), title: 'two', days: 2, activities: [activity(11, { kind: 'daily' })] },
	],
};
const curriculum: Curriculum = { areas: [area] };
const monday = Temporal.PlainDate.from('2026-03-02');

test('milestoneAt walks the milestones in order', () => {
	for (const k of [0, 1, 2]) expect(milestoneAt(area, k)?.id).toBe(id(2));
	for (const k of [3, 4]) expect(milestoneAt(area, k)?.id).toBe(id(3));
	expect(milestoneAt(area, 5)).toBeUndefined();
});

test('dueActivities follows the milestone covering k', () => {
	expect(dueActivities(curriculum, 2, monday)).toEqual([
		{ areaId: id(1), activity: area.milestones[0]!.activities[0]!, milestoneId: id(2) },
	]);
	expect(dueActivities(curriculum, 3, monday).map((d) => d.milestoneId)).toEqual([id(3)]);
	expect(dueActivities(curriculum, 5, monday)).toEqual([]);
});

test('a weekly activity is due only on its weekdays', () => {
	const weekly: Curriculum = {
		areas: [
			{
				...area,
				milestones: [
					{
						id: id(2),
						title: 'w',
						days: 3,
						activities: [activity(10, { kind: 'weekly', weekdays: [1, 3, 5] })],
					},
				],
			},
		],
	};
	expect(dueActivities(weekly, 0, monday)).toHaveLength(1);
	expect(dueActivities(weekly, 0, monday.add({ days: 1 }))).toEqual([]);
});

test('scaledFloor rounds up and never drops below 1', () => {
	expect(scaledFloor(10, 0.8)).toBe(8);
	expect(scaledFloor(1, 0.8)).toBe(1);
	expect(scaledFloor(5, 0.64)).toBe(4);
	expect(scaledFloor(1, 0.1)).toBe(1);
});
