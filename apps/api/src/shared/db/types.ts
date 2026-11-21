import type { SqlTarget } from '@tsundoku/db';
import type { Logger } from '@tsundoku/lib/log';

/** What a module that reads or writes a user's rows takes: the database and a logger. */
export interface UserDataDeps {
	/** `asUser` runs on it and cancels through it; a `BunSqlDatabase` satisfies it. */
	database: SqlTarget;
	logger: Logger;
}

/** A goal of one user, named by the id in the URL (which may not be an id at all). */
export interface GoalLookup {
	userId: string;
	goalId: string;
}
