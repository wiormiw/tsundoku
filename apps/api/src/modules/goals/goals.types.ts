import type { ApprovePlanBody, CreateGoalBody } from '@tsundoku/contracts';
import type { Clock } from '@tsundoku/lib/time';
import type { GoalLookup, UserDataDeps } from '#src/shared/db/types.ts';

export interface GoalsModuleDeps extends UserDataDeps {
	/** "Today" for the start-date check and the time of the facts the API writes. */
	clock: Clock;
}

export interface CreateGoalInput {
	userId: string;
	body: CreateGoalBody;
}

export interface ApprovePlanInput extends GoalLookup {
	body: ApprovePlanBody;
}
