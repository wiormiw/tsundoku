import type { ApprovePlanBody, CreateGoalBody } from '@tsundoku/contracts';
import type { Clock } from '@tsundoku/lib/time';
import type { Engine } from '#src/infra/types.ts';
import type { Publish } from '#src/shared/ws/types.ts';
import type { GoalLookup, UserDataDeps } from '#src/shared/db/types.ts';

export interface GoalsModuleDeps extends UserDataDeps {
	/** "Today" for the start-date check and the time of the facts the API writes. */
	clock: Clock;
	/** Checks a curriculum before it is approved. */
	engine: Pick<Engine, 'validateCurriculum'>;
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
