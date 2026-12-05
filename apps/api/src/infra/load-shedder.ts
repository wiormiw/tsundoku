import { monitorEventLoopDelay } from 'node:perf_hooks';
import { metrics } from '@opentelemetry/api';
import type { Resource } from '@tsundoku/lib/lifecycle';
import type { LoadShedderOptions, Pressure, Priority } from '#src/infra/types.ts';

/** The part of the limit each priority may fill, so the least needed requests are refused first. */
const SHARE: Readonly<Record<Priority, number>> = { critical: 1, normal: 0.8, low: 0.5 };
const DECREASE = 0.9;
const DECREASE_EVERY_MS = 1000;
const SAMPLE_EVERY_MS = 500;
/** Overload ends well below where it began, and not at once, so it does not flap. */
const RESUME = 0.5;
const MIN_HOLD_MS = 2000;

/**
 * Refuses requests before the process is overloaded by them. How many may run at once adapts: it
 * grows while they are fast and in use, and shrinks when they are slow. A late event loop or full
 * memory lets only critical requests in until it has passed.
 */
export class LoadShedder implements Resource {
	readonly name = 'load-shedder';
	#options: LoadShedderOptions;
	#now: () => number;
	#limit: number;
	#inFlight = 0;
	#lastDecrease = Number.NEGATIVE_INFINITY;
	#overloadedSince: number | undefined;
	#stop: (() => void) | undefined;

	constructor(options: LoadShedderOptions) {
		this.#options = options;
		this.#now = options.now ?? (() => performance.now());
		// From the bottom: a burst right after a start must not be let in before anything is known.
		this.#limit = options.minInFlight;
	}

	async start(): Promise<void> {
		const loop = monitorEventLoopDelay({ resolution: 10 });
		loop.enable();
		// The container's limit, or the host's memory without one (trap 17).
		const memory = process.constrainedMemory();
		const timer = setInterval(() => {
			this.observe({
				loopDelayMs: loop.percentile(99) / 1e6,
				memoryRatio: process.memoryUsage.rss() / memory,
			});
			loop.reset();
		}, SAMPLE_EVERY_MS);
		timer.unref();
		this.#stop = () => {
			clearInterval(timer);
			loop.disable();
		};
	}

	async [Symbol.asyncDispose](): Promise<void> {
		this.#stop?.();
		this.#stop = undefined;
	}

	/** Lets a request in and returns what ends it, or undefined to refuse it. */
	admit(priority: Priority): (() => void) | undefined {
		const overloaded = this.#overloadedSince !== undefined && priority !== 'critical';
		if (overloaded || this.#inFlight >= Math.max(1, Math.floor(this.#limit * SHARE[priority]))) {
			metrics
				.getMeter('tsundoku')
				.createCounter('http.server.shed', { description: 'Requests refused under load.' })
				.add(1, { priority, reason: overloaded ? 'overloaded' : 'limit' });
			return undefined;
		}
		this.#inFlight++;
		const began = this.#now();
		let ended = false;
		return () => {
			if (ended) return;
			ended = true;
			this.#adapt(this.#now() - began);
			this.#inFlight--;
		};
	}

	/** Takes one sample; `start` does, twice a second. */
	observe({ loopDelayMs, memoryRatio }: Pressure): void {
		const { maxLoopDelayMs, maxMemoryRatio } = this.#options;
		if (this.#overloadedSince === undefined) {
			if (loopDelayMs > maxLoopDelayMs || memoryRatio > maxMemoryRatio) {
				this.#overloadedSince = this.#now();
			}
			return;
		}
		const held = this.#now() - this.#overloadedSince >= MIN_HOLD_MS;
		if (held && loopDelayMs < maxLoopDelayMs * RESUME && memoryRatio < maxMemoryRatio) {
			this.#overloadedSince = undefined;
		}
	}

	#adapt(latencyMs: number): void {
		const { targetLatencyMs, minInFlight, maxInFlight } = this.#options;
		if (latencyMs > targetLatencyMs) {
			if (this.#now() - this.#lastDecrease < DECREASE_EVERY_MS) return;
			this.#lastDecrease = this.#now();
			this.#limit = Math.max(minInFlight, this.#limit * DECREASE);
		} else if (this.#inFlight >= this.#limit * 0.5) {
			// About one more per limit's worth of fast requests; an idle server does not raise it.
			this.#limit = Math.min(maxInFlight, this.#limit + 1 / this.#limit);
		}
	}
}
