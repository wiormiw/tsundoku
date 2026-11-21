import type { GoalDay, FoldCarry } from '@tsundoku/contracts';
import type { GoalPhase } from '@tsundoku/contracts';
import type { Rules } from './rules.ts';

/** A retro.prolonged or retro.ended fact waiting for the day it takes effect (the day after). */
export interface ControlEvent {
	date: string;
	kind: 'prolonged' | 'ended';
	extraActiveDays: number;
}

/**
 * The fold's working state: the carry (what a snapshot keeps) plus what only the days since the
 * start need. Days are folded in order and mutate this; Tasks 4 and 5 add debt and bankruptcy
 * steps over `carry.debt` and `carry.areas`, and resume by building a state from a snapshot.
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
