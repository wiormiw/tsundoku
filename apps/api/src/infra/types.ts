import type { ServerWebSocket } from 'bun';
import type {
	Curriculum,
	Fact,
	GoalStateView,
	JobPayload,
	JobType,
	StateView,
} from '@tsundoku/contracts';
import type { Lifecycle } from '@tsundoku/lib/lifecycle';
import type { Db, DatabaseOptions, SqlTarget, Tx, UnreadableSnapshot } from '@tsundoku/db';
import type { AppError, ErrorKind } from '@tsundoku/lib/errors';
import type { Result } from '@tsundoku/lib/result';
import type { WorkerHandle } from '#src/infra/worker-handle.ts';
import type { Logger } from '@tsundoku/lib/log';
import type { Clock } from '@tsundoku/lib/time';
import type { UserDataDeps } from '#src/shared/db/types.ts';
import type { Publish } from '#src/shared/ws/types.ts';
import type { createAuth } from '#src/infra/auth.ts';
import type { INBOUND, OUTBOUND } from '#src/workers/protocol.ts';

export interface MailMessage {
	to: string;
	subject: string;
	text: string;
	/** Sent twice with one key, the mail goes out once. */
	idempotencyKey?: string;
}

export interface ResendOptions {
	apiKey: string;
	from: string;
	fetch?: FetchLike;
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
	engine: Pick<Engine, 'fold'>;
	rules: RuleOverrides;
	/** The engine's key for `rules`: a snapshot carrying another was folded under other rules. */
	rulesKey: string;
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
	rules: RuleOverrides;
	/** `ENGINE_LIBRARY_PATH`: each worker loads the engine from it. */
	engineLibraryPath: string;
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

export interface InitMessage extends Pick<
	WorkerPoolOptions,
	'rules' | 'engineLibraryPath' | 'snapshotSteps'
> {
	type: Kind<'init', typeof INBOUND>;
	database: WorkerDatabaseOptions & { applicationName: string };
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

/** Realtime tickets in Valkey: a ticket names a user, and a take removes it (single use). */
export interface TicketStore {
	put(ticket: string, userId: string, ttlS: number, signal: AbortSignal): Promise<void>;
	/** The user the ticket was issued to, once; undefined after that, or past its ttl. */
	take(ticket: string, signal: AbortSignal): Promise<string | undefined>;
}

/** Short-lived text by key, gone after its ttl: hints for a stuck activity, kept a day. */
export interface HintStore {
	put(key: string, value: string, ttlS: number, signal: AbortSignal): Promise<void>;
	/** Undefined once its ttl has passed, or never put. */
	get(key: string, signal: AbortSignal): Promise<string | undefined>;
}

/** What the hub needs of a Bun socket. Compared by identity, so it is always the raw socket. */
export type HubSocket = Pick<ServerWebSocket<unknown>, 'send' | 'close'>;

/**
 * The engine's rules the API sets, by their camelCase names (`baseMultiplier`). The defaults live
 * in the .NET engine alone; a rule left out keeps its default there.
 */
export type RuleOverrides = Readonly<Record<string, number>>;

/** One fold: a goal's facts (from the snapshot's next day when there is one), as of `today`. */
export interface EngineFoldRequest {
	facts: readonly Fact[];
	today: string;
	rules: RuleOverrides;
	/** How many of the newest closed days to answer: older snapshots would never be read. */
	keepClosed: number;
	snapshot?: GoalStateView;
}

/** The fold's state, its newest closed days (what a snapshot of each stores, oldest first), and how many it closed. */
export interface EngineFoldResult {
	state: GoalStateView;
	closed: GoalStateView[];
	/** Every day the fold closed, kept or not. */
	closedDays: number;
}

/** What a goal fixes before any plan: the areas a curriculum must cover and the range it must fill. */
export interface GoalHeader {
	areaIds: readonly string[];
	rangeActiveDays: number;
}

/** The plan a curriculum would replace, when it is a revision. */
export interface PlanRevision {
	current: Curriculum;
	activeDaysUsed: number;
	/** The share of the remaining activities that may change; no limit unless given. */
	maxChanged?: number;
}

/** One broken curriculum rule; `areaId` or `id` (a milestone or an activity) says where. */
export interface CurriculumIssue {
	code: string;
	message: string;
	areaId?: string;
	id?: string;
}

/**
 * The .NET engine, called in-process through bun:ffi. Each call is synchronous and blocks its
 * thread for the engine's work: folds run in the pool's workers, and only the cheap calls (a
 * curriculum check, the rules key) on the main thread.
 */
export interface Engine {
	fold(request: EngineFoldRequest): EngineFoldResult;
	validateCurriculum(
		curriculum: Curriculum,
		goal: GoalHeader,
		revision?: PlanRevision,
	): CurriculumIssue[];
	/** The rules with the defaults filled in, as snapshots carry them; throws on rules that do not cohere. */
	rulesKey(rules: RuleOverrides): string;
}

/** What runs each type of job. At least once, so a second run of the same job must do no harm. */
export type JobHandlers = {
	[T in JobType]: (payload: JobPayload<T>, signal: AbortSignal) => Promise<Result<void, AppError>>;
};

export interface JobRunnerOptions {
	database: Pick<SqlTarget, 'db'>;
	lifecycle: Pick<Lifecycle, 'linkedSignal' | 'signal'>;
	logger: Logger;
	/** Valkey's; BullMQ blocks on its connections, so it has its own. */
	url: string;
	connectTimeoutMs: number;
	/** The namespace of BullMQ's keys. */
	prefix: string;
	/** `JOB_CONCURRENCY`, `JOB_ATTEMPTS`, `JOB_BACKOFF_MS`, and how long each type may run. */
	concurrency: number;
	attempts: number;
	backoffMs: number;
	timeouts: Readonly<Record<JobType, number>>;
	/** `OUTBOX_POLL_MS`, `OUTBOX_BATCH`, `OUTBOX_LEASE_S`, `OUTBOX_MAX_DISPATCHES`. */
	pollMs: number;
	batch: number;
	leaseS: number;
	maxDispatches: number;
}

/**
 * Computes one goal's state. Bootstrap passes the progress module's own use case over its cache
 * and singleflight, so every module that needs a state shares one fold per key and they never
 * import each other.
 */
export type StateLoader = (
	input: FoldTask,
	signal: AbortSignal,
) => Promise<Result<StateView, AppError>>;

/** An OpenAI-compatible API: Groq, OpenRouter and others. */
export interface LlmProvider {
	name: string;
	/** Up to and including `/v1`. */
	baseUrl: string;
	apiKey: string;
	model: string;
}

export interface LlmOptions {
	/** In the order they are tried; none turns AI off. */
	providers: readonly LlmProvider[];
	timeoutMs: number;
	breakerFailures: number;
	breakerResetMs: number;
	logger: Logger;
	/** A test's seam. */
	fetch?: FetchLike;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface LlmMessage {
	role: 'system' | 'user' | 'assistant';
	content: string;
}

/** The model's answer (JSON text) and the provider that gave it. */
export interface LlmAnswer {
	content: string;
	provider: string;
}

export interface CompleteOptions {
	/** 0 where answers must be comparable over time (grading); 0.3 when not given. */
	temperature: number;
	/** Only this provider (by name): a caller that checks answers moves on to the next itself. */
	provider?: string;
}

export interface Llm {
	enabled: boolean;
	/** Undefined when no provider gave an answer. */
	complete(
		messages: readonly LlmMessage[],
		signal: AbortSignal,
		options?: CompleteOptions,
	): Promise<LlmAnswer | undefined>;
}

export interface TranscriptOptions {
	ytDlpPath: string;
	/** For sites that ask for a login; a Netscape cookies file. */
	cookiesPath?: string | undefined;
	maxDurationS: number;
	/** Speech to text, for a video without captions; none reads captions only. */
	speech?: LlmProvider | undefined;
	logger: Logger;
	fetch?: FetchLike;
}

export interface TranscriptSource {
	/** What the video says; undefined when that cannot be had. */
	read(url: string, signal: AbortSignal): Promise<string | undefined>;
}

/** What a module that checks or changes plans works with. */
export interface PlanningDeps extends UserDataDeps {
	/** "Today" of a goal, and the time of the facts the API writes. */
	clock: Clock;
	/** Checks a curriculum before it is approved or proposed. */
	engine: Pick<Engine, 'validateCurriculum'>;
	/** Which phase a goal is in, and how far, is the fold's answer. */
	loadState: StateLoader;
	/** `PLAN_REVISION_MAX_RATIO`: how much of what remains a revision may change. */
	revisionMaxRatio: number;
	/** Tells the user's devices what changed. */
	publish: Publish;
}

/** What a module that asks the AI on a user's behalf needs: the model and a daily budget. */
export interface AiWorkDeps extends PlanningDeps {
	llm: Llm;
	/** Counts a user's requests against `dailyMax` a day. */
	limit: RateLimitStore;
	dailyMax: number;
}

export type Priority = 'critical' | 'normal' | 'low';

/** How hard the process is working. */
export interface Pressure {
	/** p99 of the last sample. */
	loopDelayMs: number;
	/** Resident memory against what the process may use. */
	memoryRatio: number;
}

export interface LoadShedderOptions {
	/** `SHED_*`: the bounds of how many requests run at once, and what counts as overload. */
	minInFlight: number;
	maxInFlight: number;
	targetLatencyMs: number;
	maxLoopDelayMs: number;
	maxMemoryRatio: number;
	now?: () => number;
}
