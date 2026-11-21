import type { StateView } from '@tsundoku/contracts';
import type { Db, DatabaseOptions, SqlTarget, Tx, UnreadableSnapshot } from '@tsundoku/db';
import type { Rules } from '@tsundoku/engines/rules';
import type { AppError, ErrorKind } from '@tsundoku/lib/errors';
import type { Result } from '@tsundoku/lib/result';
import type { WorkerHandle } from '#src/infra/worker-handle.ts';
import type { Logger } from '@tsundoku/lib/log';
import type { createAuth } from '#src/infra/auth.ts';
import type { INBOUND, OUTBOUND } from '#src/workers/protocol.ts';

export interface MailMessage {
	to: string;
	subject: string;
	text: string;
}

export interface Mailer {
	send(message: MailMessage, signal: AbortSignal): Promise<void>;
}

export type Auth = ReturnType<typeof createAuth>;

/** A limit as better-auth states it: at most `max` requests per `window` seconds. */
export interface RateLimitRule {
	window: number;
	max: number;
}

/** Whether one request may pass, and if not, how many seconds until one would. */
export interface RateLimitDecision {
	allowed: boolean;
	retryAfter: number | null;
}

/**
 * better-auth's `rateLimit.customStorage`: one atomic check-and-take per request, so concurrent
 * requests cannot all pass a stale read.
 */
export interface RateLimitStore {
	consume(key: string, rule: RateLimitRule): Promise<RateLimitDecision>;
}

/** What `start` remembers about a native sign-in until the browser comes back from Google. */
export interface NativeFlow {
	codeChallenge: string;
	redirectUri: string;
	clientState: string;
}

/** What a one-time code stands for: the session to hand over, if the verifier matches. */
export interface NativeGrant {
	sessionToken: string;
	codeChallenge: string;
	userId: string;
}

/** Flows and codes live briefly and are read once: a take removes what it returns, atomically. */
export interface AuthCodeStore {
	putFlow(id: string, flow: NativeFlow, ttlS: number, signal: AbortSignal): Promise<void>;
	takeFlow(id: string, signal: AbortSignal): Promise<NativeFlow | undefined>;
	putCode(code: string, grant: NativeGrant, ttlS: number, signal: AbortSignal): Promise<void>;
	takeCode(code: string, signal: AbortSignal): Promise<NativeGrant | undefined>;
}

/** What a Valkey-backed cache that fails open is configured with. */
export interface FailOpenOptions {
	/** Prefixes every key, so tests (or a second app) never share entries. */
	prefix: string;
	logger: Logger;
	/** How long one call may wait on Valkey before it is skipped and the request carries on. */
	timeoutMs: number;
}

/**
 * A goal's computed state, kept for the lifetime of its key (the key carries the goal's last fact
 * seq, so a new fact makes the entry unreachable). A cache that errs or is slow answers as if it
 * were empty: the state is recomputed, never refused.
 */
export interface StateCache {
	get(key: string, signal: AbortSignal): Promise<StateView | undefined>;
	set(key: string, view: StateView, signal: AbortSignal): Promise<void>;
}

/** What a fold needs: ids only, so the main thread never clones facts (trap 39). */
export interface FoldTask {
	userId: string;
	goalId: string;
	/** The open day, `YYYY-MM-DD` in the goal's timezone. */
	today: string;
}

/** What a fold answers: the view (about 10 KB for 90 days) and how much work it did. */
export interface FoldSummary extends StateView {
	/** How many days this fold closed and wrote a snapshot for. */
	closedDays: number;
}

/** Where each part of a fold spent its time, in milliseconds. */
export interface WorkerTimings {
	loadMs: number;
	foldMs: number;
	writeMs: number;
}

export interface FoldTimings extends WorkerTimings {
	/** In the pool's queue, before a worker took it. */
	queuedMs: number;
}

/** A fold's result with what the worker measured of it. */
export interface FoldRun {
	summary: FoldSummary;
	factCount: number;
	timings: WorkerTimings;
}

/** How a worker opens its database; a worker reads none of the parent's environment. */
export interface WorkerDatabaseOptions extends Pick<
	DatabaseOptions,
	'url' | 'poolMax' | 'idleTimeoutS' | 'connectTimeoutS' | 'closeTimeoutS' | 'maxLifetimeS'
> {
	limits: NonNullable<DatabaseOptions['limits']>;
}

export interface FoldTaskDeps {
	/** The worker's database, with the pool that carries its cancels. */
	target: SqlTarget;
	rules: Rules;
	/** How many stale snapshots to step back over before folding from scratch. */
	snapshotSteps: number;
	/** Reports the backend's pid once the transaction has one. */
	onBackend?: (pid: number) => void;
	/** Told of each snapshot passed over because its state did not parse (once per fold). */
	onUnreadableSnapshot?: (found: UnreadableSnapshot) => void;
	/** A test seam: runs in the fold's transaction between the staleness probe and the fact load. */
	afterStalenessProbe?: (tx: Tx) => Promise<void>;
}

export interface WorkerPoolOptions {
	size: number;
	queueMax: number;
	/** A fold may run this long, then it is cancelled. */
	foldTimeoutMs: number;
	/** A worker silent this long after a cancel is killed (its backend cancelled first). */
	killGraceMs: number;
	startTimeoutMs: number;
	/** A worker that cannot start is retried this often. */
	respawnDelayMs: number;
	/** Bounds the pid-cancel sent through `control` before a worker is killed or stopped. */
	cancelTimeoutMs: number;
	/** See `FOLD_SNAPSHOT_STEPS`. */
	snapshotSteps: number;
	database: WorkerDatabaseOptions;
	rules: Rules;
	/** The API database's control pool: a hard kill cancels the worker's backend through it. */
	control: Db;
	logger: Logger;
	/** The worker's module; the fold worker unless a test substitutes one. */
	workerUrl?: URL;
}

export interface WorkerHandleOptions {
	url: URL;
	/** Sent when the worker comes online. */
	init: InitMessage;
	startTimeoutMs: number;
	/** Every message after the handshake. */
	onMessage: (message: OutboundMessage) => void;
	/** The worker threw and is gone. */
	onCrash: (error: unknown) => void;
}

type Kind<K extends string, Of extends readonly string[]> = K extends Of[number] ? K : never;

export interface InitMessage {
	type: Kind<'init', typeof INBOUND>;
	database: WorkerDatabaseOptions & { applicationName: string };
	rules: Rules;
	snapshotSteps: number;
}

export interface FoldMessage extends FoldTask {
	type: Kind<'fold', typeof INBOUND>;
	taskId: number;
}

export interface CancelMessage {
	type: Kind<'cancel', typeof INBOUND>;
	taskId: number;
}

/** Close the worker's database, answer `closed`: the worker's part of a graceful stop. */
export interface CloseMessage {
	type: Kind<'close', typeof INBOUND>;
}

export type InboundMessage = InitMessage | FoldMessage | CancelMessage | CloseMessage;

export interface OnlineMessage {
	type: Kind<'online', typeof OUTBOUND>;
}

export interface ReadyMessage {
	type: Kind<'ready', typeof OUTBOUND>;
}

export interface FailedMessage {
	type: Kind<'failed', typeof OUTBOUND>;
	message: string;
}

/** The task has its transaction: `pid` is the backend to cancel if the worker will not answer. */
export interface StartedMessage {
	type: Kind<'started', typeof OUTBOUND>;
	taskId: number;
	pid: number;
}

export interface UnreadableMessage extends UnreadableSnapshot {
	type: Kind<'unreadable', typeof OUTBOUND>;
	taskId: number;
}

export interface DoneMessage extends FoldRun {
	type: Kind<'done', typeof OUTBOUND>;
	taskId: number;
}

/** An error as plain data: a class does not survive `postMessage`. */
export interface ErrorMessage {
	type: Kind<'error', typeof OUTBOUND>;
	taskId: number;
	kind: ErrorKind;
	code: string;
	message: string;
}

export interface ClosedMessage {
	type: Kind<'closed', typeof OUTBOUND>;
}

export type OutboundMessage =
	| OnlineMessage
	| ReadyMessage
	| FailedMessage
	| StartedMessage
	| UnreadableMessage
	| DoneMessage
	| ErrorMessage
	| ClosedMessage;

/** A fold's result with what the worker measured and the time it queued. */
export interface FoldCompleted extends FoldRun {
	queuedMs: number;
}

/** A fold the pool has accepted and not yet given to a worker. */
export interface PoolEntry {
	task: FoldTask;
	signal: AbortSignal;
	enqueuedAt: number;
	resolve: (result: Result<FoldCompleted, AppError>) => void;
	reject: (reason: unknown) => void;
	/** Watches the caller's signal while queued; removed on dispatch. */
	onQueuedAbort?: () => void;
}

/** A fold a worker is running, with what the pool armed around it. */
export interface PoolRunning {
	taskId: number;
	entry: PoolEntry;
	queuedMs: number;
	/** The backend the worker's transaction runs on, once it has said. */
	pid?: number;
	/** The caller has been answered; the worker may still be unwinding. */
	settled: boolean;
	cancelled: boolean;
	deadline: Timer | undefined;
	kill: Timer | undefined;
	onAbort: () => void;
}

export interface PoolSlot {
	index: number;
	state: 'starting' | 'idle' | 'busy' | 'dead';
	handle?: WorkerHandle | undefined;
	running?: PoolRunning | undefined;
}
