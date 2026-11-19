import type { ContextManager, Logger as OtelLogger } from '@opentelemetry/api';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
	BatchLogRecordProcessor,
	LoggerProvider,
	type LogRecordExporter,
	SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { NodeSDK, type NodeSDKConfiguration } from '@opentelemetry/sdk-node';
import {
	AlwaysOnSampler,
	ParentBasedSampler,
	TraceIdRatioBasedSampler,
} from '@opentelemetry/sdk-trace';
import {
	ATTR_DEPLOYMENT_ENVIRONMENT_NAME,
	ATTR_SERVICE_NAME,
	ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import { owned } from './lifecycle.ts';

export type ObservabilityLevel =
	| 'off'
	| 'metrics'
	| 'metrics+als'
	| 'traces-sampled'
	| 'traces-full';

export interface TelemetryOptions {
	serviceName: string;
	environment: string;
	endpoint: string;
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

/**
 * Runs `flush`, giving up after `timeoutMs`; never throws. With the collector down an export
 * waits out its own retries (about 8s), which would eat most of the shutdown deadline.
 */
export async function boundedFlush(flush: () => Promise<void>, timeoutMs: number): Promise<void> {
	let timer: Timer | undefined;
	const giveUp = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, timeoutMs);
	});
	try {
		await Promise.race([flush().catch(() => undefined), giveUp]);
	} finally {
		clearTimeout(timer);
	}
}

/** Starts every shutdown at once and waits for all, so one that throws or hangs skips no other. */
export async function shutDownTogether(steps: (() => Promise<void>)[]): Promise<void> {
	await Promise.allSettled(steps.map((step) => step()));
}

/**
 * What each level hands the SDK; `undefined` means no SDK at all. Split from `createTelemetry`
 * so the choices can be asserted without registering process-global providers.
 */
export function sdkConfiguration(
	options: TelemetryOptions,
): Partial<NodeSDKConfiguration> | undefined {
	const level = options.level ?? 'traces-sampled';
	if (level === 'off') return undefined;

	const base: Partial<NodeSDKConfiguration> = {
		resource: resourceFromAttributes({
			[ATTR_SERVICE_NAME]: options.serviceName,
			[ATTR_SERVICE_VERSION]: Bun.env['npm_package_version'] ?? '0.0.0',
			[ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: options.environment,
		}),
		// Pushed to the Collector rather than scraped: a short-lived pod still reports.
		metricReaders: [
			new PeriodicExportingMetricReader({
				exporter: new OTLPMetricExporter({ url: `${options.endpoint}/v1/metrics` }),
				exportIntervalMillis: options.metricIntervalMs,
			}),
		],
	};

	if (level === 'metrics' || level === 'metrics+als') {
		return {
			...base,
			// An empty list, not an omission: with none given the SDK reads OTEL_TRACES_EXPORTER
			// and would start exporting traces anyway.
			spanProcessors: [],
			// The SDK treats null as "install none" (undefined installs its own), but its type omits it.
			contextManager:
				level === 'metrics+als'
					? new AsyncLocalStorageContextManager()
					: (null as unknown as ContextManager),
		};
	}
	return {
		...base,
		traceExporter: new OTLPTraceExporter({ url: `${options.endpoint}/v1/traces` }),
		contextManager: new AsyncLocalStorageContextManager(),
		sampler:
			level === 'traces-full'
				? new AlwaysOnSampler()
				: // Honours the caller's decision, so a trace is kept or dropped whole.
					new ParentBasedSampler({
						root: new TraceIdRatioBasedSampler(options.traceSampleRatio ?? 0.1),
					}),
	};
}

/**
 * Registers the global tracer and meter providers (as far as the level asks) and starts
 * exporting. The container creates this right after config and disposes it last, so spans
 * recorded during shutdown are flushed.
 *
 * No instrumentations are configured, so nothing is patched and nothing needs a `--preload`:
 * spans come from our own `traced` calls, and the OTel API's proxy tracer picks up the provider
 * whenever this runs.
 */
export function createTelemetry(options: TelemetryOptions): Telemetry {
	const configuration = sdkConfiguration(options);
	if (!configuration) return owned({ logger: undefined }, () => {});

	const sdk = new NodeSDK(configuration);
	sdk.start();

	// A provider of its own, not the global one: the logger is handed to whoever needs it.
	const logs = new LoggerProvider({
		...(configuration.resource ? { resource: configuration.resource } : {}),
		processors: [
			options.logExporter
				? new SimpleLogRecordProcessor({ exporter: options.logExporter })
				: new BatchLogRecordProcessor({
						exporter: new OTLPLogExporter({ url: `${options.endpoint}/v1/logs` }),
					}),
		],
	});

	// Never block exit on a telemetry flush.
	return owned({ logger: logs.getLogger(options.serviceName) }, () =>
		boundedFlush(async () => {
			await shutDownTogether([() => logs.shutdown(), () => sdk.shutdown()]);
		}, options.flushTimeoutMs ?? 3000),
	);
}
