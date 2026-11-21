import type { GoalDay, FoldCarry, GoalPhase } from '@tsundoku/contracts';
import type { DueFloor } from './classify.ts';
import type { Rules } from './rules.ts';

/** A retro.prolonged or retro.ended fact waiting for the day it takes effect (the day after). */
export interface ControlEvent {
	date: string;
	kind: 'prolonged' | 'ended';
	extraActiveDays: number;
}

/**
 * A day just closed, with what the debt step needs and `closeDay` then discards: the activities
 * due that day (floors scaled) and every amount logged on it, due or not.
 */
export interface ClosedDay extends Omit<GoalDay, 'k'> {
	/** The active-day number the day had (also for a skipped day, which does not use it up). */
	k: number;
	due: readonly DueFloor[];
	logged: ReadonlyMap<string, number> | undefined;
}

/**
 * The fold's working state: the carry (what a snapshot keeps) plus what only the days since the
 * start need. Days are folded in order and mutate this; Debt (`debt.ts`) works over `carry.debt`
 * and `carry.areas`; Task 5 adds bankruptcy and resumes by building a state from a snapshot.
 */
export interface FoldState {
	rules: Rules;
	carry: FoldCarry;
	phase: GoalPhase;
	days: GoalDay[];
	bankruptcies: { areaId: string; date: string }[];
	/** Amounts logged per local date and activity, for days not yet closed. */
	dayLogs: Map<string, Map<string, number>>;
	controls: ControlEvent[];
}
