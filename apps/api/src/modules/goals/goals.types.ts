import type { SqlTarget } from '@tsundoku/db';
import type { ApprovePlanBody, CreateGoalBody } from '@tsundoku/contracts';
import type { Logger } from '@tsundoku/lib/log';
import type { Clock } from '@tsundoku/lib/time';

export interface GoalsModuleDeps {
	/** `asUser` runs on it and cancels through it; a `BunSqlDatabase` satisfies it. */
	database: SqlTarget;
	logger: Logger;
	/** "Today" for the start-date check and the time of the facts the API writes. */
	clock: Clock;
}

export interface CreateGoalInput {
	userId: string;
	body: CreateGoalBody;
}

/** A goal of one user, named by the id in the URL (which may not be an id at all). */
export interface GoalLookup {
	userId: string;
	goalId: string;
}

export interface ApprovePlanInput extends GoalLookup {
	body: ApprovePlanBody;
}
