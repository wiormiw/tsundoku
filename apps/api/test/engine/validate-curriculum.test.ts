import { describe, expect, test } from 'bun:test';
import type { Activity, Area, Curriculum, Milestone } from '@tsundoku/contracts';
import { validateCurriculum, type GoalHeader } from '#src/engine/index.ts';

const id = () => Bun.randomUUIDv7();

const activity = (over: Partial<Activity> = {}): Activity => ({
	id: id(),
	name: 'Read',
	unit: 'pages',
	floor: 2,
	stretch: 5,
	cadence: { kind: 'daily' },
	...over,
});
const milestone = (days: number, activities: Activity[] = [activity()]): Milestone => ({
	id: id(),
	title: 'M',
	days,
	activities,
});
const area = (milestones: Milestone[], areaId = id()): Area => ({
	id: areaId,
	name: 'A',
	milestones,
});

const header = (areas: Area[], rangeActiveDays = 30): GoalHeader => ({
	areaIds: areas.map((a) => a.id),
	rangeActiveDays,
});

describe('validateCurriculum', () => {
	test('a covering curriculum of exactly the goal areas has no issues', () => {
		const areas = [area([milestone(20), milestone(10)]), area([milestone(30)])];
		expect(validateCurriculum({ areas }, header(areas))).toEqual([]);
	});

	test('a missing and an unknown area are each one area_mismatch issue', () => {
		const a = area([milestone(30)]);
		const b = area([milestone(30)]);
		const stranger = area([milestone(30)]);
		const issues = validateCurriculum({ areas: [a, stranger] }, header([a, b]));
		expect(issues).toEqual([
			{ code: 'curriculum.area_mismatch', areaId: b.id, message: expect.any(String) },
			{ code: 'curriculum.area_mismatch', areaId: stranger.id, message: expect.any(String) },
		]);
	});

	test('the same area twice is an area_mismatch', () => {
		const a = area([milestone(30)]);
		const again = area([milestone(30)], a.id);
		const issues = validateCurriculum({ areas: [a, again] }, header([a]));
		expect(issues.map((i) => i.code)).toEqual(['curriculum.area_mismatch']);
	});

	test('an activity id repeated across areas is one duplicate_activity issue', () => {
		const shared = activity();
		const a = area([milestone(30, [shared])]);
		const b = area([milestone(30, [{ ...shared }])]);
		expect(validateCurriculum({ areas: [a, b] }, header([a, b]))).toEqual([
			{ code: 'curriculum.duplicate_activity', id: shared.id, message: expect.any(String) },
		]);
	});

	test('a milestone id repeated is one duplicate_milestone issue', () => {
		const m = milestone(15);
		const a = area([m, { ...m, activities: [activity()] }]);
		expect(validateCurriculum({ areas: [a] }, header([a]))).toEqual([
			{ code: 'curriculum.duplicate_milestone', id: m.id, message: expect.any(String) },
		]);
	});

	test('an area whose milestones fall short of the range is range_not_covered', () => {
		const a = area([milestone(10), milestone(19)]);
		const ok = area([milestone(30)]);
		expect(validateCurriculum({ areas: [a, ok] }, header([a, ok], 30))).toEqual([
			{ code: 'curriculum.range_not_covered', areaId: a.id, message: expect.any(String) },
		]);
	});

	test('an area with no milestones is range_not_covered', () => {
		const a = area([]);
		expect(validateCurriculum({ areas: [a] }, header([a])).map((i) => i.code)).toEqual([
			'curriculum.range_not_covered',
		]);
	});

	test('a hand-made floor above the stretch is floor_exceeds_stretch', () => {
		const bad = activity({ floor: 9, stretch: 3 });
		const a = area([milestone(30, [bad])]);
		expect(validateCurriculum({ areas: [a] }, header([a]))).toEqual([
			{ code: 'curriculum.floor_exceeds_stretch', id: bad.id, message: expect.any(String) },
		]);
	});

	test('issues from several rules are all reported', () => {
		const dup = activity();
		const a = area([milestone(5, [dup, dup])]);
		const codes = validateCurriculum({ areas: [a] } as Curriculum, header([a])).map((i) => i.code);
		expect(codes).toEqual(['curriculum.duplicate_activity', 'curriculum.range_not_covered']);
	});
});
