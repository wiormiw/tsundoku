import { metrics } from '@opentelemetry/api';
import { LATENCY_BUCKETS_S } from '@tsundoku/lib/metrics';
import type { FoldTimings } from '#src/infra/types.ts';

// Instruments are looked up where they are used: the provider may be registered after import.
const meter = () => metrics.getMeter('tsundoku');

const durations = () =>
	meter().createHistogram('worker_pool.task.duration', {
		unit: 's',
		description: 'Where a fold spent its time, by phase: queued, load, fold, write.',
		advice: { explicitBucketBoundaries: LATENCY_BUCKETS_S },
	});

/** Records each phase of a fold under its own `phase` attribute. */
export function recordTimings(timings: Partial<FoldTimings>): void {
	const histogram = durations();
	for (const [name, ms] of Object.entries(timings)) {
		histogram.record(ms / 1000, { phase: name.replace(/Ms$/, '') });
	}
}

export const countRestart = (): void => meter().createCounter('worker_pool.restarts').add(1);

/** Reports the queue's depth when the metric reader collects; returns what detaches it. */
export function observeQueueDepth(depth: () => number): () => void {
	const gauge = meter().createObservableGauge('worker_pool.queue_depth', {
		description: 'Folds waiting for a worker.',
	});
	const observe = (result: { observe: (value: number) => void }) => result.observe(depth());
	gauge.addCallback(observe);
	return () => gauge.removeCallback(observe);
}
