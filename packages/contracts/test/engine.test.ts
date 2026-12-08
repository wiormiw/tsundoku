import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import {
	Curriculum,
	FACT_TYPES,
	FIXED_CRITERIA,
	Fact,
	GoalStateView,
	TRIAL_EVIDENCE,
	UNITS,
} from '@tsundoku/contracts';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const activity = { id: id(1), name: 'Push-ups', unit: 'reps', floor: 10, stretch: 20 };
const curriculum = {
	areas: [
		{
			id: id(2),
			name: 'Body',
			milestones: [
				{
					id: id(3),
					title: 'Start',
					days: 30,
					activities: [{ ...activity, cadence: { kind: 'daily' } }],
				},
			],
		},
	],
};

const common = {
	id: id(9),
	goalId: id(8),
	seq: '12',
	v: 1,
	occurredAt: '2026-01-01T10:00:00.000Z',
	receivedAt: '2026-01-01T10:00:01.000Z',
};
const samples: Record<(typeof FACT_TYPES)[number], unknown> = {
	'goal.created': {
		title: 'Fit',
		areas: [{ id: id(2), name: 'Body' }],
		rangeActiveDays: 100,
		startDate: '2026-01-01',
		timezone: 'Asia/Jakarta',
		caps: { offlinePerMonth: 3 },
	},
	'plan.approved': { planVersion: 1, curriculum },
	'revision.approved': { planVersion: 2, curriculum, reason: 'bankruptcy' },
	'activity.logged': { activityId: id(1), amount: 12, note: 'ok' },
	'day.marked_offline': { date: '2026-01-05' },
	'day.unmarked_offline': { date: '2026-01-05' },
	'debt.rated': { areaId: id(2), date: '2026-01-05', rating: 'right' },
	'retro.prolonged': { extraActiveDays: 10 },
	'retro.ended': {},
	'settings.changed': { timezone: 'UTC' },
	'goal.renamed': { title: 'Fitter' },
};
const fact = (type: string, data: unknown, over: object = {}) => ({
	...common,
	type,
	data,
	...over,
});

describe('Fact', () => {
	test('there is one sample per fact type', () => {
		expect(Object.keys(samples).sort()).toEqual([...FACT_TYPES].sort());
	});
	for (const type of FACT_TYPES) {
		test(`parses ${type}`, () => {
			expect(v.safeParse(Fact, fact(type, samples[type])).success).toBe(true);
		});
	}
	test('goalId may be null', () => {
		expect(v.safeParse(Fact, fact('retro.ended', {}, { goalId: null })).success).toBe(true);
	});
	test('rejects an unknown type', () => {
		expect(v.safeParse(Fact, fact('goal.deleted', {})).success).toBe(false);
	});
	test('rejects seq as a number', () => {
		expect(v.safeParse(Fact, fact('retro.ended', {}, { seq: 12 })).success).toBe(false);
	});
});

describe('Curriculum', () => {
	test('parses a valid curriculum', () => {
		expect(v.safeParse(Curriculum, curriculum).success).toBe(true);
		expect(UNITS).toContain('reps');
	});
	test('rejects floor > stretch', () => {
		const bad = structuredClone(curriculum);
		bad.areas[0]!.milestones[0]!.activities[0]!.floor = 30;
		expect(v.safeParse(Curriculum, bad).success).toBe(false);
	});
	test('rejects empty weekly weekdays', () => {
		const bad = structuredClone(curriculum) as any;
		bad.areas[0].milestones[0].activities[0].cadence = { kind: 'weekly', weekdays: [] };
		expect(v.safeParse(Curriculum, bad).success).toBe(false);
	});
	test('rejects duplicate weekdays', () => {
		const bad = structuredClone(curriculum) as any;
		bad.areas[0].milestones[0].activities[0].cadence = { kind: 'weekly', weekdays: [1, 1] };
		expect(v.safeParse(Curriculum, bad).success).toBe(false);
	});
	test('a milestone parses with and without a trial', () => {
		const withTrial = structuredClone(curriculum) as any;
		withTrial.areas[0].milestones[0].trial = {
			task: 'Explain it',
			evidence: 'code',
			criteria: ['names the invariant'],
			timeLimitMin: 30,
		};
		expect(v.safeParse(Curriculum, withTrial).success).toBe(true);
		expect(FIXED_CRITERIA).toEqual(['correct', 'complete', 'limits', 'follow-ups']);
		expect(TRIAL_EVIDENCE).toEqual(['code', 'figures', 'text']);
	});
	test('rejects a trial with four criteria or an unknown evidence kind', () => {
		const trial = { task: 't', evidence: 'text', criteria: ['a', 'b', 'c', 'd'] };
		const four = structuredClone(curriculum) as any;
		four.areas[0].milestones[0].trial = trial;
		expect(v.safeParse(Curriculum, four).success).toBe(false);
		const video = structuredClone(curriculum) as any;
		video.areas[0].milestones[0].trial = { ...trial, criteria: ['a'], evidence: 'video' };
		expect(v.safeParse(Curriculum, video).success).toBe(false);
	});
	test('rejects 4 areas and 0 areas', () => {
		const area = curriculum.areas[0]!;
		expect(v.safeParse(Curriculum, { areas: [area, area, area, area] }).success).toBe(false);
		expect(v.safeParse(Curriculum, { areas: [] }).success).toBe(false);
	});
});

describe('GoalStateView', () => {
	const sample = async (): Promise<any> =>
		Bun.file(new URL('../samples/GoalStateView.json', import.meta.url)).json();

	test('parses an empty running state', async () => {
		expect(v.safeParse(GoalStateView, await sample()).success).toBe(true);
	});

	test('parses a retrospective state with plans and debt', async () => {
		const state = await sample();
		const item = { activityId: id(1), areaId: id(2), amount: 4, createdK: 3, dueByK: 5 };
		state.phase = 'retrospective';
		state.days.push({ date: '2026-01-03', status: 'retrospective', k: null });
		state.debt = [{ activityId: id(1), amount: 4, overdue: true }];
		state.carry.plans = [{ effectiveFrom: '2026-01-01', curriculum }];
		state.carry.debt = [item];
		state.carry.pendingMarks = [{ date: '2026-01-09', marked: true }];
		const parsed = v.safeParse(GoalStateView, state);
		expect(parsed.success).toBe(true);
		expect(JSON.parse(JSON.stringify(state))).toEqual(state);
	});

	test('rejects a debt item with a negative amount', async () => {
		const state = await sample();
		state.carry.debt = [{ activityId: id(1), areaId: id(2), amount: -1, createdK: 0, dueByK: 2 }];
		expect(v.safeParse(GoalStateView, state).success).toBe(false);
		const view = await sample();
		view.debt = [{ activityId: id(1), amount: -1, overdue: false }];
		expect(v.safeParse(GoalStateView, view).success).toBe(false);
	});
});
