import type { SpanKind } from '@opentelemetry/api';
import type { Logger } from './log.ts';
import type { ProblemBody } from './problem.ts';
import type { Clock } from './time.ts';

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
