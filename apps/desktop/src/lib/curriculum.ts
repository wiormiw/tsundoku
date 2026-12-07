// A goal's plan, as contracts' `Curriculum` describes it.
import type { CurriculumIssue } from './bindings.ts';

export const UNITS = ['reps', 'minutes', 'pages', 'sessions', 'count', 'done'] as const;
export type Unit = (typeof UNITS)[number];

export type Cadence = { kind: 'daily' } | { kind: 'weekly'; weekdays: number[] };

export type Activity = {
	id: string;
	name: string;
	unit: Unit;
	floor: number;
	stretch: number;
	cadence: Cadence;
	deliverable?: string;
};

export const TRIAL_EVIDENCE = ['code', 'figures', 'text'] as const;
export type PlanTrial = {
	task: string;
	evidence: (typeof TRIAL_EVIDENCE)[number];
	criteria: string[];
	timeLimitMin?: number;
};

export type Milestone = {
	id: string;
	title: string;
	days: number;
	activities: Activity[];
	trial?: PlanTrial;
};
export type Area = { id: string; name: string; milestones: Milestone[] };
export type Curriculum = { areas: Area[] };

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** "daily", or "Mon, Wed, Fri". */
export function cadenceText(cadence: Cadence): string {
	if (cadence.kind === 'daily') return 'daily';
	return [...cadence.weekdays]
		.sort((a, b) => a - b)
		.map((d) => WEEKDAYS[d - 1])
		.join(', ');
}

/** The plan from a command's untyped JSON; `null` when there is none. */
export function asCurriculum(value: unknown): Curriculum | null {
	if (!value || typeof value !== 'object' || !Array.isArray((value as Curriculum).areas))
		return null;
	return value as Curriculum;
}

export type Issue = Pick<CurriculumIssue, 'code' | 'message'> & {
	id?: string | null;
	areaId?: string | null;
};

export function blankActivity(): Activity {
	return {
		id: crypto.randomUUID(),
		name: '',
		unit: 'minutes',
		floor: 15,
		stretch: 30,
		cadence: { kind: 'daily' },
	};
}

export function blankTrial(): PlanTrial {
	return { task: '', evidence: 'text', criteria: [''] };
}

export function blankMilestone(): Milestone {
	return { id: crypto.randomUUID(), title: '', days: 30, activities: [blankActivity()] };
}

const amountOk = (n: number) => Number.isInteger(n) && n >= 1;

/**
 * What the contract itself refuses, so the editor can say it before a round trip. The server's
 * issues (areas, coverage, duplicate ids) stay the authority.
 */
export function localIssues(plan: Curriculum): Issue[] {
	const issues: Issue[] = [];
	const add = (code: string, message: string, id: string) => issues.push({ code, message, id });
	if (plan.areas.length < 1 || plan.areas.length > 3)
		issues.push({ code: 'local.areas', message: 'A goal has one to three areas' });
	for (const area of plan.areas) {
		for (const m of area.milestones) {
			if (!m.title.trim()) add('local.empty_name', 'Name the milestone', m.id);
			if (!amountOk(m.days)) add('local.days', 'Days are a whole number, at least 1', m.id);
			if (m.activities.length === 0)
				add('local.no_activity', 'A milestone needs an activity', m.id);
			if (m.trial) {
				const t = m.trial;
				if (!t.task.trim()) add('local.trial_task', 'Say what the trial asks', m.id);
				if (t.criteria.length < 1 || t.criteria.length > 3 || t.criteria.some((c) => !c.trim()))
					add('local.trial_criteria', 'A trial has one to three criteria, each filled', m.id);
				if (t.timeLimitMin !== undefined && !amountOk(t.timeLimitMin))
					add('local.trial_time', 'The time limit is a whole number of minutes', m.id);
			}
			for (const a of m.activities) {
				if (!a.name.trim()) add('local.empty_name', 'Name the activity', a.id);
				if (!amountOk(a.floor) || !amountOk(a.stretch))
					add('local.amount', 'Amounts are whole numbers, at least 1', a.id);
				else if (a.stretch < a.floor)
					add('curriculum.floor_exceeds_stretch', 'The stretch must be at least the floor', a.id);
				if (a.cadence.kind === 'weekly') {
					const days = a.cadence.weekdays;
					if (days.length === 0) add('local.weekdays', 'Pick at least one weekday', a.id);
					else if (new Set(days).size !== days.length)
						add('local.weekdays', 'Each weekday once', a.id);
				}
			}
		}
	}
	return issues;
}

/** The messages that belong under the field or block with this id. */
export function issuesFor(id: string, issues: Issue[]): string[] {
	return issues.filter((i) => i.id === id || i.areaId === id).map((i) => i.message);
}

/** The API's limit on areas open at once, across goals (`MAX_GOAL_AREAS` in contracts). */
export const MAX_GOAL_AREAS = 3;

/** How many areas a new goal may still have: ended goals free theirs. */
export function areasLeft(goals: { status: string; areas: unknown[] }[]): number {
	const open = goals.filter((g) => g.status !== 'ended').reduce((n, g) => n + g.areas.length, 0);
	return Math.max(0, MAX_GOAL_AREAS - open);
}
