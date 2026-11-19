import type { Logger as OtelLogger, SpanKind } from '@opentelemetry/api';
import type { LogRecordExporter } from '@opentelemetry/sdk-logs';
import type { PushMetricExporter } from '@opentelemetry/sdk-metrics';
import type { SpanExporter } from '@opentelemetry/sdk-trace';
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
