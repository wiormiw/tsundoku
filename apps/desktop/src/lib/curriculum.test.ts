import { describe, expect, it } from 'vitest';
import { areasLeft, blankActivity, issuesFor, localIssues, type Curriculum } from './curriculum.ts';

function valid(): Curriculum {
	return {
		areas: ['a1', 'a2'].map((id) => ({
			id,
			name: `Area ${id}`,
			milestones: [
				{
					id: `${id}-m1`,
					title: 'First',
					days: 30,
					activities: [{ ...blankActivity(), id: `${id}-x`, name: 'Read', floor: 10, stretch: 20 }],
				},
			],
		})),
	};
}

describe('localIssues', () => {
	it('finds nothing in a valid two-area plan', () => {
		expect(localIssues(valid())).toEqual([]);
	});

	it('flags a stretch below the floor with the activity id', () => {
		const plan = valid();
		const activity = plan.areas[0]!.milestones[0]!.activities[0]!;
		activity.stretch = 5;
		expect(localIssues(plan)).toEqual([
			expect.objectContaining({ code: 'curriculum.floor_exceeds_stretch', id: 'a1-x' }),
		]);
	});

	it('flags an unfinished trial on its milestone', () => {
		const plan = valid();
		const milestone = plan.areas[0]!.milestones[0]!;
		milestone.trial = { task: 'Explain it', evidence: 'text', criteria: ['a', 'b', 'c', 'd'] };
		expect(localIssues(plan).map((i) => [i.code, i.id])).toEqual([
			['local.trial_criteria', 'a1-m1'],
		]);
		milestone.trial = { task: ' ', evidence: 'code', criteria: ['a'], timeLimitMin: 0 };
		expect(localIssues(plan).map((i) => i.code)).toEqual(['local.trial_task', 'local.trial_time']);
		milestone.trial = {
			task: 'Explain it',
			evidence: 'figures',
			criteria: ['a'],
			timeLimitMin: 30,
		};
		expect(localIssues(plan)).toEqual([]);
	});

	it('flags a milestone with no activity', () => {
		const plan = valid();
		plan.areas[1]!.milestones[0]!.activities = [];
		expect(localIssues(plan)).toEqual([expect.objectContaining({ id: 'a2-m1' })]);
	});

	it('flags duplicate weekdays', () => {
		const plan = valid();
		plan.areas[0]!.milestones[0]!.activities[0]!.cadence = { kind: 'weekly', weekdays: [1, 3, 1] };
		expect(localIssues(plan)).toEqual([expect.objectContaining({ id: 'a1-x' })]);
	});

	it('flags an empty name', () => {
		const plan = valid();
		plan.areas[0]!.milestones[0]!.title = '  ';
		expect(localIssues(plan)).toEqual([expect.objectContaining({ id: 'a1-m1' })]);
	});
});

describe('issuesFor', () => {
	it('keeps the messages for one id', () => {
		const issues = [
			{ code: 'x', message: 'one', id: 'a', areaId: null },
			{ code: 'y', message: 'two', id: 'b', areaId: null },
			{ code: 'z', message: 'three', id: null, areaId: 'a' },
		];
		expect(issuesFor('a', issues)).toEqual(['one', 'three']);
	});
});

describe('areasLeft', () => {
	const goal = (status: string, n: number, id = status) => ({
		id,
		status,
		areas: Array.from({ length: n }, (_, i) => ({ id: `${id}${i}`, name: `a${i}` })),
	});

	it('counts drafting, running and retrospective goals against the three', () => {
		expect(areasLeft([])).toBe(3);
		expect(areasLeft([goal('running', 2)])).toBe(1);
		expect(areasLeft([goal('drafting', 1), goal('retrospective', 2)])).toBe(0);
	});

	it("frees an ended goal's areas", () => {
		expect(areasLeft([goal('ended', 3)])).toBe(3);
	});
});
