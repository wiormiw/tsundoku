import type { GoalRow, trialAttempt } from '@tsundoku/db';
import type {
	AiGrading,
	Milestone,
	SaveAttemptBody,
	SelfScoreBody,
	TrialAttemptView,
} from '@tsundoku/contracts';
import type { AiWorkDeps } from '#src/infra/types.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

/** `limit` and `dailyMax` count started attempts (`TRIAL_DAILY_MAX`). */
export interface TrialsModuleDeps extends AiWorkDeps {
	/** The names of the providers grading goes to, in order. */
	providers: readonly string[];
	/** `TRIAL_PASS_MARK`. */
	passMark: number;
	/** `TRIAL_FOLLOWUPS`: questions the grader asks per attempt. */
	followups: number;
}

export type AttemptRow = typeof trialAttempt.$inferSelect;

export interface MilestoneLookup extends GoalLookup {
	milestoneId: string;
}

export interface AttemptLookup {
	userId: string;
	attemptId: string;
}

export interface SaveAttemptInput extends AttemptLookup {
	body: SaveAttemptBody;
}

/** A started or resumed attempt; `created` tells the router 201 from 200. */
export interface StartedAttempt {
	attempt: TrialAttemptView;
	created: boolean;
}

/** A milestone of the plan in force, with the active day it starts on (0 for the first). */
export interface PlacedMilestone {
	milestone: Milestone;
	startDay: number;
}

/** What every trial step needs to know of the goal. */
export interface GoalTrials {
	goal: GoalRow;
	/** In plan order: by area, then by milestone. */
	milestones: PlacedMilestone[];
	/** Closed active days; a milestone has started when its `startDay` is at most this. */
	activeDaysUsed: number;
	aiGrading: AiGrading;
}

export interface SelfScoreInput extends AttemptLookup {
	body: SelfScoreBody;
}
