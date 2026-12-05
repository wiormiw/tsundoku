import type {
	ApprovePlanBody,
	CreateGoalBody,
	ProlongGoalBody,
	RevisePlanBody,
	RevisionReason,
	StateView,
} from '@tsundoku/contracts';
import type { GoalRow } from '@tsundoku/db';
import type { Clock } from '@tsundoku/lib/time';
import type { Engine, StateLoader } from '#src/infra/types.ts';
import type { Publish } from '#src/shared/ws/types.ts';
import type { GoalLookup, UserDataDeps } from '#src/shared/db/types.ts';

export interface GoalsModuleDeps extends UserDataDeps {
	/** "Today" for the start-date check and the time of the facts the API writes. */
	clock: Clock;
	/** Checks a curriculum before it is approved. */
	engine: Pick<Engine, 'validateCurriculum'>;
	/** Which phase a goal is in, and how far, is the fold's answer. */
	loadState: StateLoader;
	/** `PLAN_REVISION_MAX_RATIO`: how much of what remains a revision may change. */
	revisionMaxRatio: number;
	/** Tells the user's other devices about facts this module wrote. */
	publish: Publish;
}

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
