import type {
	ApprovePlanBody,
	CreateGoalBody,
	ProlongGoalBody,
	RenameGoalBody,
	RevisePlanBody,
	RevisionReason,
	StateView,
} from '@tsundoku/contracts';
import type { GoalRow } from '@tsundoku/db';
import type { PlanningDeps } from '#src/infra/types.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

export type GoalsModuleDeps = PlanningDeps;

export interface CreateGoalInput {
	userId: string;
	body: CreateGoalBody;
}

export interface ApprovePlanInput extends GoalLookup {
	body: ApprovePlanBody;
}

export interface RevisePlanInput extends GoalLookup {
	body: RevisePlanBody;
}

export interface RenameGoalInput extends GoalLookup {
	body: RenameGoalBody;
}

export interface ProlongGoalInput extends GoalLookup {
	body: ProlongGoalBody;
}

/** A goal with the state it is in today. */
export interface GoalNow {
	goal: GoalRow;
	state: StateView;
	/** The start of the goal's local day. */
	dayStart: Date;
}

/** A new version of a goal's plan, checked before it is stored. */
export interface PlanChange {
	goal: GoalRow;
	curriculum: RevisePlanBody['curriculum'];
	reason: RevisionReason;
	rangeActiveDays: number;
	activeDaysUsed: number;
	maxChanged?: number;
}
