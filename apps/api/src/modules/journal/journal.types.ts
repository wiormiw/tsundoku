import type { SqlTarget } from '@tsundoku/db';
import type {
	GoalStatus,
	PushFactsBody,
	RegisterDeviceBody,
	RejectionReason,
} from '@tsundoku/contracts';
import type { Publish } from '#src/shared/ws/types.ts';
import type { Logger } from '@tsundoku/lib/log';

export interface JournalModuleDeps {
	/** `asUser` runs on it and cancels through it; a `BunSqlDatabase` satisfies it. */
	database: SqlTarget;
	logger: Logger;
	/** `FACTS_PUSH_MAX`: the most facts one push may carry. */
	factsPushMax: number;
	/** Tells the user's other devices about facts this module wrote. */
	publish: Publish;
}

export interface RegisterDeviceInput {
	userId: string;
	body: RegisterDeviceBody;
}

export interface PushFactsInput {
	userId: string;
	body: PushFactsBody;
}

/** What the rules need to know about one goal of the user. */
export interface GoalFacts {
	status: GoalStatus;
	timezone: string;
	/** Activities of every plan so far: a log made offline may be for one since revised away. */
	activityIds: ReadonlySet<string>;
	areaIds: ReadonlySet<string>;
}

/** The user's goals by id, as `classifyFact` reads them. */
export type GoalsById = ReadonlyMap<string, GoalFacts>;

/** `undefined` accepts the fact. */
export type Verdict = RejectionReason | undefined;
