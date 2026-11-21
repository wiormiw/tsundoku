import type { Fact, GoalStateView } from '@tsundoku/contracts';
import { allowanceCap, isBeforeLocalMidnight, localDate, monthKey } from './calendar.ts';
import { classifyDay, type DueFloor } from './classify.ts';
import { applyRatings, debtView, requiredToday, stepDebt } from './debt.ts';
import type { ClosedDay, FoldState } from './fold-state.ts';
import type { Rules } from './rules.ts';
import { dueActivities, scaledFloor } from './schedule.ts';

export interface FoldInput {
	facts: readonly Fact[];
	/** Resume from the state after a closed day (Task 5); not implemented yet. */
	snapshot?: GoalStateView;
	/** The open day, ISO date: earlier days are closed and classified, this one only reports. */
	today: string;
	rules: Rules;
}

interface DatedFact {
	fact: Fact;
	date: Temporal.PlainDate;
}

type GoalCreated = Extract<Fact, { type: 'goal.created' }>;

/** Folds a goal's facts into its state as of `today` (a full fold, from the first fact). */
export function foldGoal(input: FoldInput): GoalStateView {
	if (input.snapshot !== undefined)
		throw new Error('foldGoal: resuming from a snapshot is not implemented');
	const created = input.facts.find((f): f is GoalCreated => f.type === 'goal.created');
	if (created === undefined) throw new Error('foldGoal: no goal.created fact');
	const state = newState(created, input.rules);
	const timezone = created.data.timezone;
	const today = Temporal.PlainDate.from(input.today);
	const start = Temporal.PlainDate.from(created.data.startDate);
	const entries = ordered(input.facts, timezone);

	let next = 0;
	const ingestThrough = (limit: Temporal.PlainDate) => {
		while (next < entries.length && Temporal.PlainDate.compare(entries[next]!.date, limit) <= 0) {
			ingest(state, entries[next]!);
			next++;
		}
	};
	const before = (d: Temporal.PlainDate) => d.subtract({ days: 1 });
	const earlier =
		Temporal.PlainDate.compare(before(start), before(today)) < 0 ? before(start) : before(today);
	ingestThrough(earlier);

	for (let day = start; Temporal.PlainDate.compare(day, today) < 0; day = day.add({ days: 1 })) {
		if (state.phase === 'ended') break;
		ingestThrough(day);
		// A rating given for yesterday takes effect on today's debt, so it lands before today closes.
		applyRatings(state);
		stepDebt(state, closeDay(state, day));
		applyControls(state, day);
	}

	applyRatings(state);
	const last = state.carry.lastClosedDate;
	state.carry.lastSeq = highestSeq(
		entries,
		last === null ? undefined : Temporal.PlainDate.from(last),
	);
	return buildView(state, today, start);
}

function newState(created: GoalCreated, rules: Rules): FoldState {
	const { data } = created;
	return {
		rules,
		phase: 'running',
		days: [],
		bankruptcies: [],
		dayLogs: new Map(),
		controls: [],
		carry: {
			startDate: data.startDate,
			timezone: data.timezone,
			rangeActiveDays: data.rangeActiveDays,
			offlinePerMonthCap: data.caps.offlinePerMonth ?? null,
			plans: [],
			pendingMarks: [],
			pendingRatings: [],
			debt: [],
			areas: data.areas.map((area) => ({
				areaId: area.id,
				multiplier: rules.baseMultiplier,
				base: rules.baseMultiplier,
				replanScale: 1,
				newDebtYesterday: false,
				paidDebtOnLastClosed: false,
			})),
			activeDaysUsed: 0,
			offlineUsed: 0,
			skippedUsed: 0,
			prolongedDays: 0,
			retrospectiveDays: 0,
			monthUsage: [],
			lastClosedDate: null,
			lastSeq: '0',
		},
	};
}

/** Facts in fold order (`occurredAt`, then `seq`), each with its local date. */
function ordered(facts: readonly Fact[], timezone: string): DatedFact[] {
	const sorted = [...facts].sort(
		(a, b) =>
			Temporal.Instant.compare(
				Temporal.Instant.from(a.occurredAt),
				Temporal.Instant.from(b.occurredAt),
			) || compareSeq(a.seq, b.seq),
	);
	return sorted.map((fact) => ({ fact, date: localDate(fact.occurredAt, timezone) }));
}

function compareSeq(a: string, b: string): number {
	const [x, y] = [BigInt(a), BigInt(b)];
	return x < y ? -1 : x > y ? 1 : 0;
}

function highestSeq(
	entries: readonly DatedFact[],
	through: Temporal.PlainDate | undefined,
): string {
	let best = 0n;
	if (through !== undefined) {
		for (const { fact, date } of entries) {
			if (Temporal.PlainDate.compare(date, through) <= 0 && BigInt(fact.seq) > best)
				best = BigInt(fact.seq);
		}
	}
	return best.toString();
}

/** Takes a fact's effect into the state: plans, marks (with their deadline), logs, ratings, retros. */
function ingest(state: FoldState, { fact, date }: DatedFact): void {
	const { carry } = state;
	switch (fact.type) {
		case 'plan.approved':
			addPlan(state, carry.startDate, fact.data.curriculum);
			break;
		case 'revision.approved':
			// A revision governs from the day after the day it was approved.
			addPlan(state, date.add({ days: 1 }).toString(), fact.data.curriculum);
			break;
		case 'activity.logged': {
			const day = state.dayLogs.get(date.toString()) ?? new Map<string, number>();
			day.set(fact.data.activityId, (day.get(fact.data.activityId) ?? 0) + fact.data.amount);
			state.dayLogs.set(date.toString(), day);
			break;
		}
		case 'day.marked_offline':
		case 'day.unmarked_offline': {
			const target = Temporal.PlainDate.from(fact.data.date);
			// Only a mark or unmark made before the day's local midnight counts.
			if (!isBeforeLocalMidnight(fact.occurredAt, target, carry.timezone)) break;
			const marked = fact.type === 'day.marked_offline';
			const known = carry.pendingMarks.find((m) => m.date === fact.data.date);
			if (known === undefined) carry.pendingMarks.push({ date: fact.data.date, marked });
			else known.marked = marked;
			break;
		}
		case 'debt.rated':
			// Kept for Task 4, which applies a rating from the day after it is given.
			carry.pendingRatings.push(fact.data);
			break;
		case 'retro.prolonged':
			// Only meaningful once the retrospective has begun; while running it is ignored
			// (ingest runs before the fact's day is closed, so the phase is the one in force that day).
			if (state.phase !== 'retrospective') break;
			state.controls.push({
				date: date.toString(),
				kind: 'prolonged',
				extraActiveDays: fact.data.extraActiveDays,
			});
			break;
		case 'retro.ended':
			if (state.phase !== 'retrospective') break;
			state.controls.push({ date: date.toString(), kind: 'ended', extraActiveDays: 0 });
			break;
		default:
			break;
	}
}

function addPlan(
	state: FoldState,
	effectiveFrom: string,
	curriculum: FoldState['carry']['plans'][number]['curriculum'],
): void {
	state.carry.plans.push({ effectiveFrom, curriculum });
	// Stable, so of two plans from the same day the later fact governs.
	state.carry.plans.sort((a, b) =>
		a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : 0,
	);
}

function planAt(state: FoldState, date: Temporal.PlainDate) {
	let governing;
	for (const plan of state.carry.plans) {
		if (plan.effectiveFrom <= date.toString()) governing = plan;
	}
	return governing;
}

/** What is due on `date` (active-day number `k`), with floors scaled by each area's replan scale. */
function dueOn(state: FoldState, date: Temporal.PlainDate, k: number): DueFloor[] {
	const plan = planAt(state, date);
	if (plan === undefined) return [];
	return dueActivities(plan.curriculum, k, date).map(({ areaId, activity }) => {
		const scale = state.carry.areas.find((a) => a.areaId === areaId)?.replanScale ?? 1;
		return { areaId, activityId: activity.id, floor: scaledFloor(activity.floor, scale) };
	});
}

function monthEntry(state: FoldState, date: Temporal.PlainDate) {
	const month = monthKey(date);
	let entry = state.carry.monthUsage.find((m) => m.month === month);
	if (entry === undefined) {
		entry = { month, used: 0 };
		state.carry.monthUsage.push(entry);
	}
	return entry;
}

/** Classifies a closed day and updates the counters; returns what the debt step needs of the day. */
function closeDay(state: FoldState, date: Temporal.PlainDate): ClosedDay {
	const { carry } = state;
	const key = date.toString();
	const logged = state.dayLogs.get(key);
	let closed: ClosedDay = { date: key, status: 'retrospective', k: 0, due: [], logged };
	if (state.phase === 'retrospective') {
		state.days.push({ date: key, status: 'retrospective', k: null });
		carry.retrospectiveDays++;
	} else {
		const month = monthEntry(state, date);
		const cap = allowanceCap(date, carry.offlinePerMonthCap ?? undefined);
		const k = carry.activeDaysUsed;
		const due = dueOn(state, date, k);
		const status = classifyDay({
			marked: carry.pendingMarks.find((m) => m.date === key)?.marked ?? false,
			hasRoom: month.used < cap,
			logged,
			due,
		});
		closed = { date: key, status, k, due, logged };
		if (status === 'offline' || status === 'skipped') {
			month.used++;
			if (status === 'offline') carry.offlineUsed++;
			else carry.skippedUsed++;
			state.days.push({ date: key, status, k: null });
		} else {
			carry.activeDaysUsed++;
			state.days.push({ date: key, status, k });
		}
		if (carry.activeDaysUsed >= carry.rangeActiveDays + carry.prolongedDays) {
			state.phase = 'retrospective';
		}
	}
	carry.pendingMarks = carry.pendingMarks.filter((m) => m.date > key);
	state.dayLogs.delete(key);
	carry.lastClosedDate = key;
	return closed;
}

/** Applies retro facts dated at or before `date`: they take effect from the next day. */
function applyControls(state: FoldState, date: Temporal.PlainDate): void {
	const { carry } = state;
	const due = state.controls.filter((c) => c.date <= date.toString());
	state.controls = state.controls.filter((c) => c.date > date.toString());
	for (const control of due) {
		if (state.phase === 'ended') break;
		if (control.kind === 'ended') {
			state.phase = 'ended';
		} else {
			carry.prolongedDays += control.extraActiveDays;
			if (
				state.phase === 'retrospective' &&
				carry.activeDaysUsed < carry.rangeActiveDays + carry.prolongedDays
			) {
				state.phase = 'running';
			}
		}
	}
}

function buildView(
	state: FoldState,
	today: Temporal.PlainDate,
	start: Temporal.PlainDate,
): GoalStateView {
	const { carry } = state;
	const total = carry.rangeActiveDays + carry.prolongedDays;
	// The end date is the last active day: retrospective days push it out only once a prolong has
	// resumed the run, so the stretch of retrospective days still going on is left out.
	let retrospectiveBefore = carry.retrospectiveDays;
	if (state.phase !== 'running') {
		for (let i = state.days.length - 1; i >= 0 && state.days[i]!.status === 'retrospective'; i--) {
			retrospectiveBefore--;
		}
	}
	const lengthInDays = total + carry.offlineUsed + carry.skippedUsed + retrospectiveBefore;
	const started = Temporal.PlainDate.compare(today, start) >= 0;
	const required =
		state.phase === 'running' && started
			? requiredToday(state, dueOn(state, today, carry.activeDaysUsed))
			: [];
	return {
		phase: state.phase,
		today: today.toString(),
		endDate: start.add({ days: lengthInDays - 1 }).toString(),
		activeDaysUsed: carry.activeDaysUsed,
		activeDaysTotal: total,
		days: state.days,
		required,
		debt: debtView(carry),
		areas: carry.areas.map(({ areaId, multiplier, base, replanScale }) => ({
			areaId,
			multiplier,
			base,
			replanScale,
		})),
		allowance: carry.monthUsage.map(({ month, used }) => ({
			month,
			used,
			cap: allowanceCap(
				Temporal.PlainDate.from(`${month}-01`),
				carry.offlinePerMonthCap ?? undefined,
			),
		})),
		bankruptcies: state.bankruptcies,
		lastSeq: carry.lastSeq,
		carry,
	};
}
