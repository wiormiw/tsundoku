import type { DebtSummary, FoldCarry, RequiredActivity } from '@tsundoku/contracts';
import type { DueFloor } from './classify.ts';
import type { ClosedDay, FoldState } from './fold-state.ts';

// Float noise from `0.1` steps and `1.25 * 40` must not move a ceil, a floor or a comparison.
const EPSILON = 1e-9;
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** What an activity still owes. */
function outstanding(carry: FoldCarry, activityId: string): number {
	return carry.debt.filter((d) => d.activityId === activityId).reduce((n, d) => n + d.amount, 0);
}

/** Today's asks: each due floor plus the debt it carries in, capped at `dailyCapRatio` of the floor. */
export function requiredToday(state: FoldState, due: readonly DueFloor[]): RequiredActivity[] {
	const headroom = state.rules.dailyCapRatio - 1;
	return due.map(({ activityId, floor }) => {
		const debtDue = Math.min(
			outstanding(state.carry, activityId),
			Math.floor(floor * headroom + EPSILON),
		);
		return { activityId, floor, debtDue, total: floor + debtDue };
	});
}

/** Outstanding debt as the view lists it, oldest first; overdue once past the due-by active day. */
export function debtView(carry: FoldCarry): DebtSummary[] {
	return carry.debt.map(({ activityId, amount, dueByK }) => ({
		activityId,
		amount,
		overdue: carry.activeDaysUsed > dueByK,
	}));
}

/**
 * The debt step of a closed day. Logged amounts first fill the day's floor and the excess pays the
 * activity's debt, oldest first (an activity not due that day pays too, and so does an offline day's
 * log). Then each due activity's shortfall becomes new debt at the area's multiplier, escalated
 * first when the area's previous non-offline day also created debt. A retrospective day does neither.
 */
export function stepDebt(state: FoldState, day: ClosedDay): void {
	const { carry, rules } = state;
	if (day.status === 'retrospective') {
		for (const area of carry.areas) area.paidDebtOnLastClosed = false;
		return;
	}
	const offline = day.status === 'offline';
	const due = offline ? [] : day.due;

	const paid = new Set<string>();
	for (const [activityId, amount] of day.logged ?? []) {
		let excess = amount - (due.find((d) => d.activityId === activityId)?.floor ?? 0);
		for (const item of carry.debt) {
			if (excess <= EPSILON) break;
			if (item.activityId !== activityId) continue;
			const pay = Math.min(excess, item.amount);
			item.amount = round(item.amount - pay);
			excess -= pay;
			paid.add(item.areaId);
		}
	}
	carry.debt = carry.debt.filter((item) => item.amount > EPSILON);

	for (const area of carry.areas) {
		area.paidDebtOnLastClosed = paid.has(area.areaId);
		// Paying an area's debt off puts its multiplier back to base.
		if (paid.has(area.areaId) && !owes(carry, area.areaId)) area.multiplier = area.base;
	}
	if (offline) return;

	for (const area of carry.areas) {
		const short = due.filter(
			(d) => d.areaId === area.areaId && d.floor - (day.logged?.get(d.activityId) ?? 0) > 0,
		);
		if (short.length > 0 && area.newDebtYesterday) {
			area.multiplier = round(
				Math.min(rules.multiplierMax, area.multiplier + rules.escalationStep),
			);
		}
		for (const { activityId, floor } of short) {
			const shortfall = floor - (day.logged?.get(activityId) ?? 0);
			carry.debt.push({
				activityId,
				areaId: area.areaId,
				amount: Math.ceil(shortfall * area.multiplier - EPSILON),
				createdK: day.k,
				dueByK: day.k + rules.dueWindowDays,
			});
		}
		area.newDebtYesterday = short.length > 0;
	}
}

function owes(carry: FoldCarry, areaId: string): boolean {
	return carry.debt.some((d) => d.areaId === areaId);
}

/**
 * Applies the ratings given for the last closed day: from the next day on, "easy" raises the area's
 * base by `tuneStep`, "hard" lowers it, "right" leaves it, within [baseMin, baseMax]. A rating for a
 * day the area paid no debt on is dropped, and so is one for an older day (the carry only knows
 * whether the last closed day paid). Ratings for days not yet closed wait.
 */
export function applyRatings(state: FoldState): void {
	const { carry, rules } = state;
	const last = carry.lastClosedDate;
	if (last === null) return;
	const waiting = carry.pendingRatings.filter((r) => r.date > last);
	const due = carry.pendingRatings.filter((r) => r.date === last);
	carry.pendingRatings = waiting;
	for (const { areaId, rating } of due) {
		const area = carry.areas.find((a) => a.areaId === areaId);
		if (area === undefined || !area.paidDebtOnLastClosed) continue;
		const step = rating === 'easy' ? rules.tuneStep : rating === 'hard' ? -rules.tuneStep : 0;
		area.base = round(Math.min(rules.baseMax, Math.max(rules.baseMin, area.base + step)));
		// An area with no debt owes at its base, so the new base shows at once; one with debt keeps its
		// escalated multiplier until the debt is paid.
		if (!owes(carry, areaId)) area.multiplier = area.base;
	}
}
