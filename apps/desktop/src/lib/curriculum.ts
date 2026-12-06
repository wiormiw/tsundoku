// A goal's plan, as contracts' `Curriculum` describes it.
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

export type Milestone = { id: string; title: string; days: number; activities: Activity[] };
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
