/**
 * Every deliberate failure is an AppError with a `kind` and a stable `code`. A service says what
 * went wrong; `httpStatusByKind` alone decides which HTTP status that becomes.
 */
export type ErrorKind =
	| 'validation'
	| 'unprocessable'
	| 'payload_too_large'
	| 'not_found'
	| 'conflict'
	| 'unauthorized'
	| 'forbidden'
	| 'rate_limited'
	| 'external'
	| 'unavailable'
	| 'internal';

export interface ErrorOptions {
	details?: Record<string, unknown>;
	cause?: unknown;
}

/** Stable, client-facing codes. Add freely; clients switch on these, so never rename one. */
export const ErrorCode = {
	auth: {
		unauthenticated: 'auth.session.unauthenticated',
		sessionExpired: 'auth.session.expired',
		banned: 'auth.account.suspended',
		invalidGrant: 'auth.native.invalid_grant',
		redirectNotAllowed: 'auth.native.redirect_not_allowed',
		flowExpired: 'auth.native.flow_expired',
		providerNotConfigured: 'auth.provider.not_configured',
	},
	facts: {
		idTaken: 'facts.id_taken',
	},
	journal: {
		unknownDevice: 'journal.unknown_device',
		deviceIdTaken: 'journal.device_id_taken',
		tooManyFacts: 'journal.too_many_facts',
	},
	goals: {
		notFound: 'goals.not_found',
		combinationLocked: 'goals.combination_locked',
		startInPast: 'goals.start_date_in_past',
		notDrafting: 'goals.not_drafting',
		invalidCurriculum: 'goals.invalid_curriculum',
		notRunning: 'goals.not_running',
		notInRetrospective: 'goals.not_in_retrospective',
		alreadyDecided: 'goals.already_decided',
	},
	planner: {
		aiOff: 'planner.ai_off',
	},
	trials: {
		notFound: 'trials.not_found',
		none: 'trials.none',
		notStarted: 'trials.not_started',
		notEditable: 'trials.not_editable',
		evidenceMismatch: 'trials.evidence_mismatch',
		incomplete: 'trials.incomplete',
		aiGrading: 'trials.ai_grading',
		rubricMismatch: 'trials.rubric_mismatch',
	},
	common: {
		poolSaturated: 'common.pool.saturated',
		workerFailed: 'common.worker.failed',
		validation: 'common.request.validation_failed',
		cancelled: 'common.request.cancelled',
		rateLimited: 'common.request.rate_limited',
		payloadTooLarge: 'common.request.payload_too_large',
		timeout: 'common.request.timeout',
		unexpected: 'common.server.unexpected',
		forbidden: 'common.auth.forbidden',
		routeNotFound: 'common.route.not_found',
		unavailable: 'common.request.unavailable',
	},
} as const;

export class AppError extends Error {
	readonly kind: ErrorKind;
	readonly code: string;
	/** Shown to the client, so never anything secret. */
	readonly details?: Readonly<Record<string, unknown>>;

	constructor(kind: ErrorKind, code: string, message: string, options: ErrorOptions = {}) {
		super(message, { cause: options.cause });
		this.name = 'AppError';
		this.kind = kind;
		this.code = code;
		if (options.details) this.details = options.details;
	}
}

/**
 * A class for one stable error code. Its kind and code are literal types, so two errors are
 * never confused in a union, and it is an AppError, so the problem renderer handles it as is.
 */
export function defineError<const K extends ErrorKind, const C extends string>(
	kind: K,
	code: C,
	defaultMessage: string,
) {
	return class extends AppError {
		static readonly kind = kind;
		static readonly code = code;
		declare readonly kind: K;
		declare readonly code: C;
		constructor(message: string = defaultMessage, options?: ErrorOptions) {
			super(kind, code, message, options);
		}
	};
}

// One class per code. A code answered with different statuses at different sites gets one class
// per status, so a union never holds two classes the compiler can't tell apart.

export const Unauthenticated = defineError(
	'unauthorized',
	ErrorCode.auth.unauthenticated,
	'Sign in to access this resource.',
);
export type Unauthenticated = InstanceType<typeof Unauthenticated>;
export const SessionExpired = defineError(
	'unauthorized',
	ErrorCode.auth.sessionExpired,
	'Your session has expired. Sign in again.',
);
export type SessionExpired = InstanceType<typeof SessionExpired>;
export const AccountSuspended = defineError(
	'forbidden',
	ErrorCode.auth.banned,
	'This account is suspended.',
);
export type AccountSuspended = InstanceType<typeof AccountSuspended>;
// One message for every way a native code can fail, so a caller learns nothing about which.
export const InvalidGrant = defineError(
	'validation',
	ErrorCode.auth.invalidGrant,
	'The code or verifier is not valid.',
);
export type InvalidGrant = InstanceType<typeof InvalidGrant>;
export const RedirectNotAllowed = defineError(
	'validation',
	ErrorCode.auth.redirectNotAllowed,
	'That redirect_uri is not allowed.',
);
export type RedirectNotAllowed = InstanceType<typeof RedirectNotAllowed>;
export const SignInFlowExpired = defineError(
	'validation',
	ErrorCode.auth.flowExpired,
	'This sign-in has expired. Start again.',
);
export type SignInFlowExpired = InstanceType<typeof SignInFlowExpired>;
export const ProviderNotConfigured = defineError(
	'not_found',
	ErrorCode.auth.providerNotConfigured,
	'That sign-in provider is not configured.',
);
export type ProviderNotConfigured = InstanceType<typeof ProviderNotConfigured>;

/** A fact id already belongs to another user; ids are global, so the append is refused whole. */
export const FactIdTaken = defineError(
	'conflict',
	ErrorCode.facts.idTaken,
	'A fact id is already in use.',
);
export type FactIdTaken = InstanceType<typeof FactIdTaken>;

/** No goal of that id for this user: a goal that is not theirs reads the same as one that is not there. */
export const GoalNotFound = defineError('not_found', ErrorCode.goals.notFound, 'No such goal.');
export type GoalNotFound = InstanceType<typeof GoalNotFound>;

/** The user's open goals already hold areas, and these would take them past three. */
export const CombinationLocked = defineError(
	'conflict',
	ErrorCode.goals.combinationLocked,
	'At most 3 areas can be active at once, across all goals.',
);
export type CombinationLocked = InstanceType<typeof CombinationLocked>;

/** A goal cannot start before the user's local today. */
export const StartDateInPast = defineError(
	'validation',
	ErrorCode.goals.startInPast,
	'The start date is before today.',
);
export type StartDateInPast = InstanceType<typeof StartDateInPast>;

/** A first plan is approved only while the goal is drafting. */
export const GoalNotDrafting = defineError(
	'conflict',
	ErrorCode.goals.notDrafting,
	'This goal is not drafting, so it has no first plan to approve.',
);
export type GoalNotDrafting = InstanceType<typeof GoalNotDrafting>;

/** The curriculum parses but breaks a rule; `details.issues` lists each one. */
export const InvalidCurriculum = defineError(
	'unprocessable',
	ErrorCode.goals.invalidCurriculum,
	'The curriculum does not fit the goal.',
);
export type InvalidCurriculum = InstanceType<typeof InvalidCurriculum>;

/** Only a running goal's plan is revised; one in retrospective is prolonged instead. */
export const GoalNotRunning = defineError(
	'conflict',
	ErrorCode.goals.notRunning,
	'This goal is not running.',
);
export type GoalNotRunning = InstanceType<typeof GoalNotRunning>;

/** A goal is prolonged or ended only once its active days are used up: there is no early exit. */
export const NotInRetrospective = defineError(
	'conflict',
	ErrorCode.goals.notInRetrospective,
	'This goal is not in its retrospective.',
);
export type NotInRetrospective = InstanceType<typeof NotInRetrospective>;

/** The goal was prolonged today; that takes effect at its next midnight. */
export const AlreadyDecided = defineError(
	'conflict',
	ErrorCode.goals.alreadyDecided,
	'The retrospective was already decided today.',
);
export type AlreadyDecided = InstanceType<typeof AlreadyDecided>;

/** No AI provider is configured, or the user turned it off; plans are then written by hand. */
export const AiOff = defineError('conflict', ErrorCode.planner.aiOff, 'AI drafting is off.');
export type AiOff = InstanceType<typeof AiOff>;

/** No such attempt, activity or hint for this user. */
export const TrialNotFound = defineError(
	'not_found',
	ErrorCode.trials.notFound,
	'No such attempt.',
);
export type TrialNotFound = InstanceType<typeof TrialNotFound>;

/** The milestone has no trial to take. */
export const NoTrial = defineError(
	'conflict',
	ErrorCode.trials.none,
	'This milestone has no trial.',
);
export type NoTrial = InstanceType<typeof NoTrial>;

/** A trial opens on its milestone's first active day. */
export const MilestoneNotStarted = defineError(
	'conflict',
	ErrorCode.trials.notStarted,
	'This milestone has not started yet.',
);
export type MilestoneNotStarted = InstanceType<typeof MilestoneNotStarted>;

/** The attempt has moved past where this step is allowed. */
export const AttemptNotEditable = defineError(
	'conflict',
	ErrorCode.trials.notEditable,
	'This attempt cannot take that step now.',
);
export type AttemptNotEditable = InstanceType<typeof AttemptNotEditable>;

/** The evidence is of another kind than the trial asks for. */
export const EvidenceMismatch = defineError(
	'unprocessable',
	ErrorCode.trials.evidenceMismatch,
	'The evidence is not the kind this trial asks for.',
);
export type EvidenceMismatch = InstanceType<typeof EvidenceMismatch>;

/** Submitting needs an explanation and evidence; answering needs one answer per question. */
export const TrialIncomplete = defineError(
	'unprocessable',
	ErrorCode.trials.incomplete,
	'Something the trial needs is missing.',
);
export type TrialIncomplete = InstanceType<typeof TrialIncomplete>;

/**
 * Self-scoring while the AI can grade, or AI grading while it is off: the client picks the other
 * path.
 */
export const AiGradingConflict = defineError(
	'conflict',
	ErrorCode.trials.aiGrading,
	'Grading goes the other way while AI is on or off.',
);
export type AiGradingConflict = InstanceType<typeof AiGradingConflict>;

/** A self-score must score exactly the rubric's criteria, once each. */
export const RubricMismatch = defineError(
	'unprocessable',
	ErrorCode.trials.rubricMismatch,
	'Score each criterion of the rubric once.',
);
export type RubricMismatch = InstanceType<typeof RubricMismatch>;

/** A push names a device this user never registered. */
export const UnknownDevice = defineError(
	'validation',
	ErrorCode.journal.unknownDevice,
	'Register this device before pushing facts from it.',
);
export type UnknownDevice = InstanceType<typeof UnknownDevice>;

/** A device id already belongs to another user; ids are global. */
export const DeviceIdTaken = defineError(
	'conflict',
	ErrorCode.journal.deviceIdTaken,
	'That device id is already in use.',
);
export type DeviceIdTaken = InstanceType<typeof DeviceIdTaken>;

/** A push carries more facts than `FACTS_PUSH_MAX` allows. */
export const TooManyFacts = defineError(
	'validation',
	ErrorCode.journal.tooManyFacts,
	'Too many facts in one push.',
);
export type TooManyFacts = InstanceType<typeof TooManyFacts>;

/** Every worker is busy and the queue is full: shed the request, the client retries. */
export const PoolSaturated = defineError(
	'unavailable',
	ErrorCode.common.poolSaturated,
	'The server is busy. Try again shortly.',
);
export type PoolSaturated = InstanceType<typeof PoolSaturated>;

/** A worker died or failed a task in a way that is ours, not the caller's. */
export const WorkerFailed = defineError(
	'internal',
	ErrorCode.common.workerFailed,
	'A background worker failed.',
);
export type WorkerFailed = InstanceType<typeof WorkerFailed>;

export const ValidationFailed = defineError(
	'validation',
	ErrorCode.common.validation,
	'Invalid request.',
);
export type ValidationFailed = InstanceType<typeof ValidationFailed>;
/** The 400 answered today for a body or file over its limit (the route-level 413 is another class). */
export const ContentTooLarge = defineError(
	'validation',
	ErrorCode.common.payloadTooLarge,
	'That is larger than allowed.',
);
export type ContentTooLarge = InstanceType<typeof ContentTooLarge>;
/** A request body over a route's own ceiling, refused as it streams in: the 413 a proxy would send. */
export const PayloadTooLarge = defineError(
	'payload_too_large',
	ErrorCode.common.payloadTooLarge,
	'The request body is larger than allowed.',
);
export type PayloadTooLarge = InstanceType<typeof PayloadTooLarge>;
// Stopped before it finished, so retrying later can work: the same answer as a shutdown's.
export const RequestCancelled = defineError(
	'unavailable',
	ErrorCode.common.cancelled,
	'The request was cancelled.',
);
export type RequestCancelled = InstanceType<typeof RequestCancelled>;
export const ServiceUnavailable = defineError(
	'unavailable',
	ErrorCode.common.unavailable,
	'The server is shutting down. Try again shortly.',
);
export type ServiceUnavailable = InstanceType<typeof ServiceUnavailable>;
export const RateLimited = defineError(
	'rate_limited',
	ErrorCode.common.rateLimited,
	'Too many requests. Slow down.',
);
export type RateLimited = InstanceType<typeof RateLimited>;
export const RequestTimeout = defineError(
	'external',
	ErrorCode.common.timeout,
	'The request took too long.',
);
export type RequestTimeout = InstanceType<typeof RequestTimeout>;
export const UnexpectedError = defineError(
	'internal',
	ErrorCode.common.unexpected,
	'Unexpected error',
);
export type UnexpectedError = InstanceType<typeof UnexpectedError>;
export const Forbidden = defineError(
	'forbidden',
	ErrorCode.common.forbidden,
	'You do not have permission to do that.',
);
export type Forbidden = InstanceType<typeof Forbidden>;
export const RouteNotFound = defineError(
	'not_found',
	ErrorCode.common.routeNotFound,
	'No such route.',
);
export type RouteNotFound = InstanceType<typeof RouteNotFound>;
