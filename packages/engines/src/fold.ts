import type { Fact, GoalStateView } from '@tsundoku/contracts';
import { allowanceCap, isBeforeLocalMidnight, localDate, monthKey } from './calendar.ts';
import { classifyDay, type DueFloor } from './classify.ts';
import { applyRatings, debtView, requiredToday, stepDebt } from './debt.ts';
import type { ClosedDay, FoldState } from './fold-state.ts';
import { rulesKey, type Rules } from './rules.ts';
import { dueActivities, milestoneAt, scaledFloor } from './schedule.ts';

export interface FoldInput {
	facts: readonly Fact[];
	/** Resume from the state after a closed day; `facts` then start at the day after it. */
	snapshot?: GoalStateView;
	/** The open day, ISO date: earlier days are closed and classified, this one only reports. */
	today: string;
	rules: Rules;
	/**
	 * Called after each day this fold closes with the state a fold ending the next day would give
	 * (what a snapshot of that day stores). The view is a copy the caller may keep. A resume that
	 * closes nothing never calls it.
	 */
	onDayClosed?: (view: GoalStateView) => void;
}

interface DatedFact {
	fact: Fact;
	date: Temporal.PlainDate;
}

type GoalCreated = Extract<Fact, { type: 'goal.created' }>;

/**
 * Folds a goal's facts into its state as of `today`. With a `snapshot` it resumes after the
 * snapshot's last closed day S: `facts` are then those from the start of S+1 on, and the result
 * equals a full fold of every fact (under the same `rules`, else it throws). A fact on a day at or before S is a late one the snapshot cannot
 * take in, so it throws and the caller picks an earlier snapshot.
 */
export function foldGoal(input: FoldInput): GoalStateView {
	const { snapshot } = input;
	const created = input.facts.find((f): f is GoalCreated => f.type === 'goal.created');
	if (snapshot === undefined && created === undefined)
		throw new Error('foldGoal: no goal.created fact');
	const state =
		snapshot === undefined ? newState(created!, input.rules) : resumeState(snapshot, input.rules);
	const timezone = state.carry.timezone;
	const today = Temporal.PlainDate.from(input.today);
	const start = Temporal.PlainDate.from(state.carry.startDate);
	const entries = ordered(input.facts, timezone);
	const resumedAfter = snapshot === undefined ? null : state.carry.lastClosedDate;
	if (resumedAfter !== null) {
		for (const { fact, date } of entries) {
			if (Temporal.PlainDate.compare(date, Temporal.PlainDate.from(resumedAfter)) <= 0) {
				throw new Error(
					`foldGoal: fact ${fact.id} is on ${date.toString()}, at or before the snapshot's last closed day ${resumedAfter}; resume from an earlier snapshot`,
				);
			}
		}
	}
	const first =
		resumedAfter === null ? start : Temporal.PlainDate.from(resumedAfter).add({ days: 1 });

	let next = 0;
	// The highest seq ingested so far: every fact ingested by the end of day D is on a day <= D.
	let ingestedMax = 0n;
	const ingestThrough = (limit: Temporal.PlainDate) => {
		while (next < entries.length && Temporal.PlainDate.compare(entries[next]!.date, limit) <= 0) {
			ingest(state, entries[next]!);
			const seq = BigInt(entries[next]!.fact.seq);
			if (seq > ingestedMax) ingestedMax = seq;
			next++;
		}
	};
	const before = (d: Temporal.PlainDate) => d.subtract({ days: 1 });
	const earlier =
		Temporal.PlainDate.compare(before(start), before(today)) < 0 ? before(start) : before(today);
	ingestThrough(earlier);

	for (let day = first; Temporal.PlainDate.compare(day, today) < 0; day = day.add({ days: 1 })) {
		if (state.phase === 'ended') break;
		ingestThrough(day);
		// A rating given for yesterday takes effect on today's debt, so it lands before today closes.
		applyRatings(state);
		const closed = closeDay(state, day);
		stepDebt(state, closed);
		applyBankruptcies(state, closed);
		applyControls(state, day);
		if (input.onDayClosed !== undefined) {
			const carried = BigInt(state.carry.lastSeq);
			state.carry.lastSeq = (ingestedMax > carried ? ingestedMax : carried).toString();
			// On a copy: the closing fold applies ratings once it has no more days, and applying them
			// early here must not change how the days after this one close.
			const ending = structuredClone(state);
			applyRatings(ending);
			const opening = day.add({ days: 1 });
			input.onDayClosed(
				buildView(ending, opening, start, openDay(ending, entries.slice(next), opening)),
			);
		}
	}

	applyRatings(state);
	const last = state.carry.lastClosedDate;
	const seen = highestSeq(entries, last === null ? undefined : Temporal.PlainDate.from(last));
	// A resume only holds the facts after S, so the older ones' highest seq comes from the snapshot.
	state.carry.lastSeq = compareSeq(seen, state.carry.lastSeq) > 0 ? seen : state.carry.lastSeq;
	return buildView(state, today, start, openDay(state, entries.slice(next), today));
}

/**
 * The state the open day reports from: `state` plus the facts dated `today`, which are not
 * classified yet and so not in `state` (a plan approved today, a mark made today for tomorrow).
 * They go into a copy, so the carry (and every snapshot made from it) never holds a fact the
 * next fold will take in again.
 */
function openDay(
	state: FoldState,
	rest: readonly DatedFact[],
	today: Temporal.PlainDate,
): FoldState {
	const todays = rest.filter(({ date }) => Temporal.PlainDate.compare(date, today) <= 0);
	if (todays.length === 0) return state;
	const open = structuredClone(state);
	for (const entry of todays) ingest(open, entry);
	return open;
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
			rulesKey: rulesKey(rules),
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

/** The state a snapshot stands for; copies it so the snapshot itself is never touched. */
function resumeState(snapshot: GoalStateView, rules: Rules): FoldState {
	if (snapshot.carry.rulesKey !== rulesKey(rules)) {
		throw new Error('foldGoal: the snapshot was computed under other rules; fold from scratch');
	}
	return {
		rules,
		phase: snapshot.phase,
		days: structuredClone(snapshot.days),
		bankruptcies: structuredClone(snapshot.bankruptcies),
		dayLogs: new Map(),
		controls: [],
		carry: structuredClone(snapshot.carry),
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

/**
 * Bankruptcy, after a closed day: an area whose outstanding debt is over `bankruptcyFloorRatio`
 * times the floors of all its activities in the day's milestone (whatever their cadence, at the
 * current scale, summed as raw numbers across units) is cleared: debt gone, multiplier back to
 * base, floors from the next day scaled by `bankruptcyReplanScale`, and the bankruptcy recorded.
 * An area with no floors (past its last milestone) has no yardstick, so it cannot go bankrupt.
 */
function applyBankruptcies(state: FoldState, day: ClosedDay): void {
	if (day.status === 'retrospective') return;
	const { carry, rules } = state;
	const plan = planAt(state, Temporal.PlainDate.from(day.date));
	if (plan === undefined) return;
	for (const area of carry.areas) {
		const milestone = plan.curriculum.areas
			.filter((a) => a.id === area.areaId)
			.map((a) => milestoneAt(a, day.k))[0];
		if (milestone === undefined) continue;
		const floors = milestone.activities.reduce(
			(sum, a) => sum + scaledFloor(a.floor, area.replanScale),
			0,
		);
		const owed = carry.debt
			.filter((d) => d.areaId === area.areaId)
			.reduce((sum, d) => sum + d.amount, 0);
		if (owed <= rules.bankruptcyFloorRatio * floors + 1e-9) continue;
		carry.debt = carry.debt.filter((d) => d.areaId !== area.areaId);
		area.multiplier = area.base;
		// A bankruptcy also ends the escalation run: the next short day starts again from base.
		area.newDebtYesterday = false;
		area.replanScale = Math.round(area.replanScale * rules.bankruptcyReplanScale * 1e6) / 1e6;
		state.bankruptcies.push({ areaId: area.areaId, date: day.date });
	}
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
	open: FoldState = state,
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
	// The same test classifyDay will apply when the day closes: a marked day with room is offline.
	const month = carry.monthUsage.find((m) => m.month === monthKey(today));
	const offlineToday =
		state.phase === 'running' &&
		started &&
		open.carry.pendingMarks.some((m) => m.date === today.toString() && m.marked) &&
		(month?.used ?? 0) < allowanceCap(today, carry.offlinePerMonthCap ?? undefined);
	const required =
		state.phase === 'running' && started && !offlineToday
			? requiredToday(open, dueOn(open, today, carry.activeDaysUsed))
			: [];
	const markedOffline = open.carry.pendingMarks
		.filter((m) => m.marked && m.date >= today.toString())
		.map((m) => m.date)
		.sort();
	return {
		phase: state.phase,
		today: today.toString(),
		endDate: start.add({ days: lengthInDays - 1 }).toString(),
		activeDaysUsed: carry.activeDaysUsed,
		activeDaysTotal: total,
		days: state.days,
		required,
		offlineToday,
		markedOffline,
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
