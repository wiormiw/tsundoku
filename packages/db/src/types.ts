import type {
	ApprovedPlan,
	Fact,
	GoalStateView,
	JobPayload,
	JobType,
	RegisterDeviceBody,
} from '@tsundoku/contracts';
import type { ConnectionOptions } from '@tsundoku/lib/lifecycle';
import type { Logger } from '@tsundoku/lib/log';
import type { connect } from './client.ts';
import type { AUDIT_ACTIONS } from './schema/audit.ts';
import type { device, goal } from './schema/goals.ts';

/** `checkTimeoutMs` also bounds a readiness check queued behind a saturated pool. */
export interface DatabaseOptions extends ConnectionOptions {
	poolMax: number;
	idleTimeoutS: number;
	connectTimeoutS: number;
	/** How long disposal waits for in-flight queries before closing connections. */
	closeTimeoutS: number;
	/** A connection older than this is recycled, before infrastructure drops it silently. */
	maxLifetimeS: number;
	/** Queries slower than this are logged at warn, with operation and duration only. */
	slowQueryMs: number;
	/**
	 * Server-side limits, set on every connection. Postgres cancels the statement and frees the
	 * connection. Omitted for scripts, which may legitimately run long.
	 */
	/** Shown in `pg_stat_activity`, so one process's backends can be found. */
	applicationName?: string;
	limits?: {
		statementTimeoutMs: number;
		lockTimeoutMs: number;
		idleInTransactionTimeoutMs: number;
	};
}

export type Db = ReturnType<typeof connect>;

/** Drizzle's transaction handle. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** The pool or an open transaction. */
export type Executor = Db | Tx;

export interface MigrateOptions {
	/** Connects as the database owner; the only connection allowed to run DDL. */
	ownerUrl: string;
	/** The API's login: user and password become a role in `tsundoku_app`. */
	appUrl: string;
	migrationsFolder: string;
	connectTimeoutS: number;
	logger: Logger;
	signal: AbortSignal;
}

/** The transaction isolation levels Postgres offers; `asUser` defaults to the server's. */
export type IsolationLevel = 'read committed' | 'repeatable read' | 'serializable';

export interface AsUserOptions {
	/** Becomes `app.user_id` for the transaction. */
	userId: string;
	/** An abort cancels the running statement server-side and rejects with the signal's reason. */
	signal: AbortSignal;
	/** Names the operation for spans and metrics. */
	operation: string;
	/** One snapshot for every statement when a read must agree with itself; default is read committed. */
	isolation?: IsolationLevel;
	/** Told the backend's pid once the transaction has one, so a caller can cancel it from afar. */
	onBackend?: (pid: number) => void;
	/** Where a failed cancel request is logged, at debug. */
	logger?: Logger;
}

/** Where `asUser` runs and where it sends a cancel from. */
export interface SqlTarget {
	/** The pool, or a transaction (a test's `withRollback`), the work runs on. */
	db: Executor;
	/** A pool other than `db`'s connection, so a cancel is never queued behind the statement. */
	control: Db;
}

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export interface AuditEntry {
	userId: string;
	action: AuditAction;
	ip?: string | undefined;
	userAgent?: string | undefined;
}

/** A fact without what the database assigns. `Omit` on the union would collapse its variants. */
export type NewFact = Fact extends infer F
	? F extends Fact
		? Omit<F, 'seq' | 'receivedAt'>
		: never
	: never;

export interface AppendResult {
	/** The facts written, with the seq each was given, in input order. */
	appended: { id: string; seq: string }[];
	/** Ids already in the log (or repeated in the input): skipped, never re-sequenced. */
	duplicates: string[];
}

/** A stored snapshot whose state did not parse: only where it is, never its body. */
export interface UnreadableSnapshot {
	goalId: string;
	date: string;
}

export interface GoalSnapshotRow {
	goalId: string;
	userId: string;
	/** The last closed local day the state covers, `YYYY-MM-DD`. */
	date: string;
	lastSeq: string;
	state: GoalStateView;
}

export type GoalRow = typeof goal.$inferSelect;

/** A goal to store; the id comes from the caller so the `goal.created` fact can carry it. */
export interface NewGoal extends Pick<
	GoalRow,
	| 'id'
	| 'userId'
	| 'title'
	| 'status'
	| 'rangeActiveDays'
	| 'startDate'
	| 'timezone'
	| 'offlineCapPerMonth'
> {
	areas: readonly NewArea[];
}

export interface NewArea {
	id: string;
	name: string;
	position: number;
}

export type CurrentPlan = ApprovedPlan;

export interface NewPlan extends CurrentPlan {
	goalId: string;
	userId: string;
}

export interface NewDevice extends RegisterDeviceBody {
	userId: string;
}

export type DeviceRow = typeof device.$inferSelect;

export interface NewJob<T extends JobType = JobType> {
	/** What the job is about; a waiting job with the same key is replaced. */
	key: string;
	type: T;
	payload: JobPayload<T>;
	/** Not before this; now unless given. */
	availableAt?: Date;
}

export interface ClaimOptions {
	limit: number;
	leaseS: number;
}

/** A row the relay took, as stored: its type and payload are checked when the job runs. */
export interface ClaimedJob extends Record<string, unknown> {
	jobId: string;
	type: string;
	payload: unknown;
	traceparent: string | null;
	/** How many times it has been sent, this one included. */
	dispatches: number;
}
