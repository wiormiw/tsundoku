import { describe, expect, it } from 'vitest';
import type { Activity, Curriculum } from './curriculum.ts';
import { allowedChanges, revisionDiff } from './diff.ts';

const act = (id: string, floor = 10): Activity => ({
	id,
	name: id,
	unit: 'minutes',
	floor,
	stretch: 20,
	cadence: { kind: 'daily' },
});

// One area: m1 covers days 1-10 (past once 10 are used), m2 11-30, m3 31-60.
function plan(): Curriculum {
	return {
		areas: [
			{
				id: 'a',
				name: 'A',
				milestones: [
					{ id: 'm1', title: 'One', days: 10, activities: [act('p1'), act('p2')] },
					{ id: 'm2', title: 'Two', days: 20, activities: [act('f1'), act('f2'), act('f3')] },
					{ id: 'm3', title: 'Three', days: 30, activities: [act('f4')] },
				],
			},
		],
	};
}

describe('revisionDiff', () => {
	it('finds no change in the same plan', () => {
		expect(revisionDiff(plan(), plan(), 10)).toEqual({ changes: [], remaining: 4, changed: 0 });
	});

	it('counts a floor change in a future milestone', () => {
		const next = plan();
		next.areas[0]!.milestones[1]!.activities[0]!.floor = 15;
		const diff = revisionDiff(plan(), next, 10);
		expect(diff.changed).toBe(1);
		expect(diff.changes).toEqual([
			expect.objectContaining({ id: 'f1', kind: 'changed', milestone: 'Two' }),
		]);
	});

	it('does not count a change inside a past milestone', () => {
		const next = plan();
		next.areas[0]!.milestones[0]!.activities[0]!.floor = 15;
		expect(revisionDiff(plan(), next, 10).changed).toBe(0);
	});

	it('counts an added and a removed activity', () => {
		const next = plan();
		next.areas[0]!.milestones[2]!.activities = [act('new')];
		const diff = revisionDiff(plan(), next, 10);
		expect(diff.changed).toBe(2);
		expect(diff.changes.map((c) => [c.id, c.kind])).toEqual([
			['f4', 'removed'],
			['new', 'added'],
		]);
	});

	it('counts every activity of a resized milestone as changed', () => {
		const next = plan();
		next.areas[0]!.milestones[1]!.days = 25;
		expect(revisionDiff(plan(), next, 10).changed).toBe(3);
	});

	it('leaves past milestones out of remaining', () => {
		expect(revisionDiff(plan(), plan(), 0).remaining).toBe(6);
		expect(revisionDiff(plan(), plan(), 30).remaining).toBe(1);
	});

	it('allows at most 5 of 18 remaining, as the engine does', () => {
		expect(allowedChanges(18)).toBe(5);
		expect(allowedChanges(3)).toBe(0);
	});
});
