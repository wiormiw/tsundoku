import { describe, expect, test } from 'bun:test';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { AlwaysOnSampler, ParentBasedSampler } from '@opentelemetry/sdk-trace';
import {
	boundedFlush,
	createTelemetry,
	sdkConfiguration,
	shutDownTogether,
} from '@tsundoku/lib/telemetry';

test('a flush that hangs is abandoned at the timeout', async () => {
	const startedAt = performance.now();
	await boundedFlush(() => new Promise<void>(() => {}), 20);
	expect(performance.now() - startedAt).toBeLessThan(1000);
});

test('a flush that fails is swallowed', async () => {
	await boundedFlush(() => Promise.reject(new Error('collector down')), 1000);
});

test('a flush that finishes is waited for', async () => {
	let flushed = false;
	await boundedFlush(async () => {
		await Bun.sleep(5);
		flushed = true;
	}, 1000);
	expect(flushed).toBe(true);
});

describe('observability levels', () => {
	const base = {
		serviceName: 'svc',
		environment: 'test',
		endpoint: 'http://127.0.0.1:1',
		metricIntervalMs: 60_000,
	};

	test('off builds no SDK at all', () => {
		expect(sdkConfiguration({ ...base, level: 'off' })).toBeUndefined();
	});

	test('metrics reads and exports metrics only: no span processor, no context manager', () => {
		const config = sdkConfiguration({ ...base, level: 'metrics' })!;
		expect(config.metricReaders).toHaveLength(1);
		expect(config.spanProcessors).toEqual([]);
		expect(config.contextManager).toBeNull();
	});

	test('metrics+als adds the async-local context manager but still no traces', () => {
		const config = sdkConfiguration({ ...base, level: 'metrics+als' })!;
		expect(config.metricReaders).toHaveLength(1);
		expect(config.spanProcessors).toEqual([]);
		expect(config.contextManager).toBeInstanceOf(AsyncLocalStorageContextManager);
	});

	test('traces-sampled is parent-based over the configured ratio', () => {
		const config = sdkConfiguration({ ...base, level: 'traces-sampled', traceSampleRatio: 0.25 })!;
		expect(config.sampler).toBeInstanceOf(ParentBasedSampler);
		expect(config.sampler!.toString()).toContain('TraceIdRatioBased{0.25}');
		expect(config.traceExporter).toBeDefined();
		expect(config.contextManager).toBeInstanceOf(AsyncLocalStorageContextManager);
	});

	test('traces-full samples everything', () => {
		const config = sdkConfiguration({ ...base, level: 'traces-full' })!;
		expect(config.sampler).toBeInstanceOf(AlwaysOnSampler);
	});

	test('the default level is traces-sampled at 10%', () => {
		const config = sdkConfiguration(base)!;
		expect(config.sampler!.toString()).toContain('TraceIdRatioBased{0.1}');
	});

	test('off yields a disposable that does nothing', async () => {
		await using _telemetry = createTelemetry({ ...base, level: 'off' });
	});

	test('a failing log exporter does not prevent sdk shutdown', async () => {
		let sdkShutDown = false;
		await shutDownTogether([
			() => Promise.reject(new Error('log export is down')),
			async () => {
				sdkShutDown = true;
			},
		]);
		expect(sdkShutDown).toBe(true);
	});
});
