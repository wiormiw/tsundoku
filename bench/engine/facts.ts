import type { NewFact } from '@tsundoku/db';

export interface GoalFactsOptions {
	goalId: string;
	/** Days of activity after `START_DATE`. */
	days: number;
	/** Activities logged on a full day; the three areas have one each. */
	perDay?: number;
	seed?: number;
}

export const START_DATE = '2026-01-01';
const TIMEZONE = 'Asia/Jakarta';
const OFFSET_HOURS = 7;

/** Small deterministic PRNG, so every run of the benchmark folds the same facts. */
function mulberry32(seed: number): () => number {
	let a = seed;
	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** The instant of local `hour` on the date `offset` days after the start (Jakarta is UTC+7). */
function at(offset: number, hour: number, minute = 0): string {
	const day = Temporal.PlainDate.from(START_DATE).add({ days: offset });
	return `${day.toString()}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+07:00`;
}

/** The day `today` the fold of these facts is asked for: the day after the last one with activity. */
export const todayFor = (days: number): string =>
	Temporal.PlainDate.from(START_DATE).add({ days }).toString();

/**
 * A goal as a user would have made it: goal.created, a three-area plan, then `days` of activity
 * (about three logs a day, a tenth of them short of the floor, one day in twenty skipped) and an
 * OFFLINE mark every thirtieth day, made the evening before.
 */
export function goalFacts(options: GoalFactsOptions): NewFact[] {
	const { goalId, days } = options;
	const perDay = options.perDay ?? 3;
	const random = mulberry32(options.seed ?? 1);
	const areas = ['Language', 'Craft', 'Body'].map((name) => ({
		id: Bun.randomUUIDv7(),
		name,
		activityId: Bun.randomUUIDv7(),
		milestoneId: Bun.randomUUIDv7(),
		floor: 20 + Math.floor(random() * 3) * 10,
	}));
	const activeDays = days + 60;
	const facts: NewFact[] = [
		{
			id: Bun.randomUUIDv7(),
			goalId,
			type: 'goal.created',
			v: 1,
			occurredAt: at(-3, 20),
			data: {
				title: 'Benchmark goal',
				areas: areas.map(({ id, name }) => ({ id, name })),
				rangeActiveDays: activeDays,
				startDate: START_DATE,
				timezone: TIMEZONE,
				caps: {},
			},
		},
		{
			id: Bun.randomUUIDv7(),
			goalId,
			type: 'plan.approved',
			v: 1,
			occurredAt: at(-3, 21),
			data: {
				planVersion: 1,
				curriculum: {
					areas: areas.map((a) => ({
						id: a.id,
						name: a.name,
						milestones: [
							{
								id: a.milestoneId,
								title: 'Core',
								days: activeDays,
								activities: [
									{
										id: a.activityId,
										name: `${a.name} practice`,
										unit: 'minutes',
										floor: a.floor,
										stretch: a.floor * 2,
										cadence: { kind: 'daily' },
									},
								],
							},
						],
					})),
				},
			},
		},
	];
	const log = (day: number, hour: number, area: (typeof areas)[number], amount: number) =>
		facts.push({
			id: Bun.randomUUIDv7(),
			goalId,
			type: 'activity.logged',
			v: 1,
			occurredAt: at(day, hour, Math.floor(random() * 60)),
			data: { activityId: area.activityId, amount },
		});
	for (let day = 0; day < days; day++) {
		if (day % 30 === 29) {
			// The evening before, so the mark is in time (fold-semantics: marks before the day's midnight).
			facts.push({
				id: Bun.randomUUIDv7(),
				goalId,
				type: 'day.marked_offline',
				v: 1,
				occurredAt: at(day, 21),
				data: { date: Temporal.PlainDate.from(START_DATE).add({ days: day + 1 }).toString() },
			});
			continue;
		}
		if (day % 30 === 0 && day > 0) continue; // the marked day: no activity
		if (random() < 0.05) continue; // skipped
		for (let i = 0; i < perDay; i++) {
			const area = areas[i % areas.length]!;
			const short = random() < 0.1;
			log(day, 8 + Math.floor(i / areas.length) * 4 + (i % areas.length), area, short ? area.floor - 5 : area.floor + Math.floor(random() * 20));
		}
	}
	return facts;
}
