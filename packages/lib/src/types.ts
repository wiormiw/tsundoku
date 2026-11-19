import type { Logger as OtelLogger, SpanKind } from '@opentelemetry/api';
import type { LogRecordExporter } from '@opentelemetry/sdk-logs';
import type { PushMetricExporter } from '@opentelemetry/sdk-metrics';
import type { SpanExporter } from '@opentelemetry/sdk-trace';
import type { Logger } from './log.ts';
import type { BREAKER_STATES } from './circuit-breaker.ts';

export interface StrOptions {
	minLength?: number;
	default?: string;
}

export interface IntOptions {
	min?: number;
	max?: number;
	default?: number;
}

/** What `traced` and `tracedChild` take beyond the span's name, attributes and work. */
export interface TracedOptions {
	kind?: SpanKind | undefined;
	/** The signal the work runs under, so its abort reads as cancelled rather than failed. */
	signal?: AbortSignal | undefined;
}

export interface ProblemIds {
	requestId: string;
	traceId?: string | undefined;
}

export interface ProblemResult {
	body: ProblemBody;
	status: number;
}

export interface CapturedLogger {
	logger: Logger;
	lines: Record<string, unknown>[];
}

/** A clock a test can move forward. */
export interface MutableClock extends Clock {
	advance(by: Temporal.DurationLike): void;
}

export type OtlpProtocol = 'grpc' | 'http/protobuf' | 'http/json';

export interface OtlpUrls {
	traces: string;
	metrics: string;
	logs: string;
}

export interface OtlpExporters {
	trace: SpanExporter;
	metric: PushMetricExporter;
	log: LogRecordExporter;
}

export type ObservabilityLevel =
	| 'off'
	| 'metrics'
	| 'metrics+als'
	| 'traces-sampled'
	| 'traces-full';

export interface TelemetryOptions {
	serviceName: string;
	environment: string;
	/** Base address of the collector: `http://host:4617` for grpc, `http://host:4618` for HTTP. */
	endpoint: string;
	protocol: OtlpProtocol;
	metricIntervalMs: number;
	/** How long disposal waits for the final flush. Default 3000. */
	flushTimeoutMs?: number;
	/** How much to collect. Default 'traces-sampled'. */
	level?: ObservabilityLevel;
	/** Share of root traces kept at 'traces-sampled'. Default 0.1. */
	traceSampleRatio?: number;
	/** Replaces the OTLP log exporter (tests); records then export synchronously. */
	logExporter?: LogRecordExporter;
}

export interface Telemetry extends AsyncDisposable {
	/** Where log records go; undefined when the level is 'off'. Hand it to `createLogger`. */
	readonly logger: OtelLogger | undefined;
}

export type BreakerState = (typeof BREAKER_STATES)[number];

export interface BreakerOptions {
	readonly failureThreshold: number;
	readonly resetTimeoutMs: number;
	readonly halfOpenMaxCalls?: number;
	/** Count only dependency failures (timeouts, 5xx). A 404 or 422 shows the dependency is healthy. */
	readonly isFailure?: (error: unknown) => boolean;
	readonly now?: () => number;
	readonly onStateChange?: (from: BreakerState, to: BreakerState) => void;
}

/**
 * Every deliberate failure is an AppError with a `kind` and a stable `code`. A service says what
 * went wrong; `httpStatusByKind` alone decides which HTTP status that becomes.
 */
export type ErrorKind =
	| 'validation'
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

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };

export type Phase = 'starting' | 'ready' | 'draining' | 'stopped';

/**
 * Where the process is in its life, and the root signal every long-running loop watches. It
 * doesn't own teardown: the container disposes what it built, in reverse. This only says when.
 */
export interface Lifecycle {
	readonly signal: AbortSignal;
	phase(): Phase;
	isReady(): boolean;
	isAlive(): boolean;
	markReady(): void;
	/** Readiness fails from here; requests in flight carry on. */
	beginDraining(reason: string): void;
	/** Tells everything still running to stop. */
	abort(reason: string): void;
	markStopped(): void;
	/** Aborts on shutdown, on timeout, or on any of the given signals. */
	linkedSignal(timeoutMs: number, ...signals: (AbortSignal | undefined)[]): AbortSignal;
}

export interface SignalOptions {
	shutdown: (reason: string) => Promise<void>;
	/** After this, exit whether or not shutdown finished. */
	hardExitMs: number;
	logger: Logger;
	exit?: (code: number) => void;
	on?: (signal: string, listener: (...args: unknown[]) => void) => void;
}

export interface HealthResult {
	ok: boolean;
	detail?: string;
}

/** Something the container builds that may need starting, draining, health-checking and release. */
export interface Resource extends AsyncDisposable {
	readonly name: string;
	start?(signal: AbortSignal): Promise<void>;
	drain?(signal: AbortSignal): Promise<void>;
	check?(signal: AbortSignal): Promise<HealthResult>;
}

export interface LoggerOptions {
	level: string;
	service: string;
	environment: string;
	enabled?: boolean;
	/** When given, every record is also emitted to it (OTLP). Stdout output is unchanged. */
	otelLogger?: OtelLogger | undefined;
	/** Where lines are written; stdout by default. Tests pass a sink to stay quiet. */
	destination?: { write(line: string): unknown };
}

/** RFC 9457 problem details. */
export interface ProblemBody {
	type: string;
	title: string;
	status: number;
	detail: string;
	code: string;
	details?: Readonly<Record<string, unknown>>;
	/** Identifies the request in the logs; always present. */
	requestId: string;
	/** The trace's id, when the request was traced; the two are different ids. */
	traceId?: string;
}

/**
 * What a service returns when it can fail in a way the caller should handle: a value, or one of
 * the errors its type names. `throw` is left for bugs and infrastructure failing.
 */
export type Result<T, E> = Ok<T> | Err<E>;

export type Ok<T> = { readonly ok: true; readonly value: T };

// One `{ ok: false }` branch per error, so narrowing on one error leaves the rest.
export type Err<E> = E extends unknown ? { readonly ok: false; readonly error: E } : never;

/**
 * The errors and the value, read off a result rather than inferred through `Err<E>`: inference
 * picks one candidate from a union of `{ ok: false }` branches, not all of them.
 */
export type ErrorOf<R> = R extends { ok: false; error: infer E } ? E : never;

export type ValueOf<R> = R extends { ok: true; value: infer T } ? T : never;

export interface RetryOptions {
	/** Total attempts, including the first one. */
	readonly attempts: number;
	readonly baseMs: number;
	readonly capMs: number;
	/** Return true only for transient failures: timeouts, 429, 502/503/504, deadlocks, ECONNRESET. */
	readonly isRetryable: (error: unknown) => boolean;
	/** Server hint (Retry-After) in ms. It has priority over the computed delay. */
	readonly retryAfterMs?: (error: unknown) => number | undefined;
	readonly signal?: AbortSignal;
	readonly random?: () => number;
	readonly onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
}

/** True only when A and B are the same type, not merely assignable either way. */
export type Equal<A, B> =
	(<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false;

export interface Clock {
	now(): Temporal.Instant;
}
