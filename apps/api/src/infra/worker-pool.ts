import { sql } from 'drizzle-orm';
import { untilAborted } from '@tsundoku/lib/abort';
import {
	AppError,
	GoalNotFound,
	PoolSaturated,
	RequestTimeout,
	ServiceUnavailable,
	WorkerFailed,
} from '@tsundoku/lib/errors';
import type { HealthResult, Resource } from '@tsundoku/lib/lifecycle';
import type { Logger } from '@tsundoku/lib/log';
import { err, ok, type Result } from '@tsundoku/lib/result';
import { traced } from '@tsundoku/lib/tracing';
import { WorkerHandle } from '#src/infra/worker-handle.ts';
import { countRestart, observeQueueDepth, recordTimings } from '#src/infra/worker-pool-metrics.ts';
import type {
	ErrorMessage,
	FoldCompleted,
	PoolEntry,
	PoolRunning,
	PoolSlot,
	FoldSummary,
	FoldTask,
	InboundMessage,
	OutboundMessage,
	WorkerPoolOptions,
} from '#src/infra/types.ts';

const FOLD_WORKER = new URL('../workers/fold.worker.ts', import.meta.url);

const toAppError = ({ kind, code, message }: ErrorMessage): AppError =>
	code === GoalNotFound.code ? new GoalNotFound(message) : new AppError(kind, code, message);

/**
 * Runs folds on Bun Workers from ids: each worker owns its database pool and reads the facts
 * itself, so the main thread clones and decodes nothing (the assessment measured this at 3.4x the
 * throughput with a 2 ms p99 loop delay). One task per worker at a time; others queue, up to
 * `queueMax`. Cancellation is a message the worker turns into a server-side query cancel, because
 * `terminate()` leaves a running query running (trap 38); only a worker that stays silent for
 * `killGraceMs` after a cancel is killed, its backend cancelled from here first. Disposing asks each
 * worker to close its database before its thread is ended.
 */
export class WorkerPool implements Resource {
	readonly name = 'worker-pool';
	#options: WorkerPoolOptions;
	#log: Logger;
	#slots: PoolSlot[] = [];
	#queue: PoolEntry[] = [];
	#accepting = true;
	#disposed = false;
	// Aborted first thing in dispose: ends a respawn's wait and a spawn in flight.
	#stop = new AbortController();
	#nextTask = 0;
	#idleWaiters: Array<() => void> = [];
	#detachGauge: (() => void) | undefined;

	/** Builds nothing that runs: `start` spawns the workers. */
	constructor(options: WorkerPoolOptions) {
		this.#options = options;
		this.#log = options.logger.child({ component: 'worker-pool' });
	}

	async start(signal: AbortSignal): Promise<void> {
		this.#detachGauge = observeQueueDepth(() => this.#queue.length);

		this.#slots = Array.from({ length: this.#options.size }, (_, index): PoolSlot => ({
			index,
			state: 'dead',
		}));
		try {
			await Promise.all(this.#slots.map((slot) => this.#spawn(slot, signal)));
		} catch (error) {
			await this[Symbol.asyncDispose]();
			throw error;
		}
	}

	/**
	 * Folds one goal. A failure the caller should handle is an `err` (no such goal, saturated,
	 * timed out, worker failed); an aborted `signal` rejects with its reason, at once: the worker
	 * is told to cancel and frees itself, or is killed past the deadline.
	 */
	run(task: FoldTask, signal: AbortSignal): Promise<Result<FoldSummary, AppError>> {
		return traced(
			'fold',
			{ 'tsundoku.fold.today': task.today },
			async (span) => {
				const done = await this.#submit(task, signal);
				if (!done.ok) return done;
				const { summary, factCount, timings, queuedMs } = done.value;
				span.setAttributes({
					'tsundoku.fold.queued_ms': queuedMs,
					'tsundoku.fold.load_ms': timings.loadMs,
					'tsundoku.fold.fold_ms': timings.foldMs,
					'tsundoku.fold.write_ms': timings.writeMs,
					'tsundoku.fold.facts': factCount,
					'tsundoku.fold.closed_days': summary.closedDays,
				});
				return ok(summary);
			},
			{ signal },
		);
	}

	#submit(task: FoldTask, signal: AbortSignal): Promise<Result<FoldCompleted, AppError>> {
		signal.throwIfAborted();
		if (!this.#accepting) return Promise.resolve(err(new ServiceUnavailable()));
		return new Promise((resolve, reject) => {
			const entry: PoolEntry = { task, signal, enqueuedAt: performance.now(), resolve, reject };
			const idle = this.#slots.find((slot) => slot.state === 'idle');
			if (idle) return this.#dispatch(idle, entry);
			if (this.#queue.length >= this.#options.queueMax) return resolve(err(new PoolSaturated()));
			this.#queue.push(entry);
			entry.onQueuedAbort = () => {
				const at = this.#queue.indexOf(entry);
				if (at < 0) return;
				this.#queue.splice(at, 1);
				reject(signal.reason);
			};
			signal.addEventListener('abort', entry.onQueuedAbort, { once: true });
		});
	}

	#dispatch(slot: PoolSlot, entry: PoolEntry): void {
		if (entry.onQueuedAbort) entry.signal.removeEventListener('abort', entry.onQueuedAbort);
		if (entry.signal.aborted) {
			entry.reject(entry.signal.reason);
			const next = this.#queue.shift();
			if (next) this.#dispatch(slot, next);
			return;
		}
		const queuedMs = performance.now() - entry.enqueuedAt;
		recordTimings({ queuedMs });
		const taskId = ++this.#nextTask;
		const running: PoolRunning = {
			taskId,
			entry,
			queuedMs,
			settled: false,
			cancelled: false,
			deadline: undefined,
			kill: undefined,
			onAbort: () => {
				this.#settle(running, undefined, entry.signal.reason);
				this.#cancel(slot, running);
			},
		};
		slot.state = 'busy';
		slot.running = running;
		entry.signal.addEventListener('abort', running.onAbort, { once: true });
		running.deadline = setTimeout(() => {
			this.#settle(running, err(new RequestTimeout()));
			this.#cancel(slot, running);
		}, this.#options.foldTimeoutMs);
		this.#send(slot, { type: 'fold', taskId, ...entry.task });
	}

	/** Resolves the caller once, with a result or (with `reason`) a rejection. */
	#settle(running: PoolRunning, result?: Result<FoldCompleted, AppError>, reason?: unknown): void {
		if (running.settled) return;
		running.settled = true;
		if (result) running.entry.resolve(result);
		else running.entry.reject(reason);
	}

	/** Asks the worker to cancel its query; if it stays silent past the deadline it is killed. */
	#cancel(slot: PoolSlot, running: PoolRunning): void {
		if (running.cancelled) return;
		running.cancelled = true;
		this.#send(slot, { type: 'cancel', taskId: running.taskId });
		running.kill = setTimeout(() => void this.#kill(slot, running), this.#options.killGraceMs);
	}

	/** Drops what a task armed: its deadline, its kill timer and its watch on the caller's signal. */
	#release(running: PoolRunning): void {
		clearTimeout(running.deadline);
		clearTimeout(running.kill);
		running.entry.signal.removeEventListener('abort', running.onAbort);
	}

	/** Frees a task's slot for the next one. */
	#finish(slot: PoolSlot, running: PoolRunning): void {
		this.#release(running);
		slot.running = undefined;
		slot.state = 'idle';
		const next = this.#queue.shift();
		if (next) this.#dispatch(slot, next);
		else if (this.#queue.length === 0) this.#notifyIdle();
	}

	#send(slot: PoolSlot, message: InboundMessage): void {
		slot.handle?.send(message);
	}

	#onMessage(slot: PoolSlot, handle: WorkerHandle, message: OutboundMessage): void {
		if (slot.handle !== handle) return;
		const running = slot.running;
		switch (message.type) {
			case 'started':
				if (running?.taskId === message.taskId) running.pid = message.pid;
				return;
			case 'unreadable':
				// Ids and a date, never the state: a snapshot is a cache the next fold rewrites.
				this.#log.warn(
					{ goalId: message.goalId, date: message.date },
					'unreadable snapshot skipped',
				);
				return;
			case 'done':
			case 'error': {
				if (running?.taskId !== message.taskId) return;
				if (message.type === 'done') {
					const { summary, factCount, timings } = message;
					recordTimings(timings);
					this.#settle(running, ok({ summary, factCount, timings, queuedMs: running.queuedMs }));
				} else {
					this.#settle(running, err(toAppError(message)));
				}
				return this.#finish(slot, running);
			}
		}
	}

	/** A worker died (an uncaught throw, trap 40): fail its task and put a new one in its place. */
	#crashed(slot: PoolSlot, handle: WorkerHandle, error: unknown): void {
		if (slot.handle !== handle || this.#disposed) return;
		this.#log.error({ err: error, worker: slot.index }, 'worker crashed');
		void this.#replace(slot, new WorkerFailed('The worker stopped.', { cause: error }));
	}

	async #kill(slot: PoolSlot, running: PoolRunning): Promise<void> {
		if (slot.running !== running || this.#disposed) return;
		this.#log.warn({ worker: slot.index }, 'worker ignored a cancel; killing it');
		await this.#replace(slot, new WorkerFailed('The worker was killed.'));
	}

	async #cancelBackend(pid: number | undefined): Promise<void> {
		if (pid === undefined) return;
		try {
			await untilAborted(
				Promise.resolve(this.#options.control.execute(sql`select pg_cancel_backend(${pid})`)),
				AbortSignal.timeout(this.#options.cancelTimeoutMs),
			);
		} catch (error) {
			// statement_timeout is the backstop.
			this.#log.warn({ err: error, pid }, 'cancelling a worker backend failed');
		}
	}

	async #replace(slot: PoolSlot, failure: AppError): Promise<void> {
		const { running, handle } = slot;
		if (running) {
			this.#settle(running, err(failure));
			this.#release(running);
		}
		slot.running = undefined;
		slot.state = 'dead';
		slot.handle = undefined;
		// terminate() would leave its query running (trap 38): cancel the backend first.
		await this.#cancelBackend(running?.pid);
		handle?.terminate();
		this.#notifyIdle();
		// Disposed while the cancel was out: nothing to replace.
		if (this.#disposed) return;
		countRestart();
		void this.#respawn(slot);
	}

	async #respawn(slot: PoolSlot): Promise<void> {
		while (!this.#disposed) {
			try {
				await this.#spawn(
					slot,
					AbortSignal.any([AbortSignal.timeout(this.#options.startTimeoutMs), this.#stop.signal]),
				);
				return;
			} catch (error) {
				// A spawn cut short by dispose is not a failure to report.
				if (this.#disposed) return;
				this.#log.error({ err: error, worker: slot.index }, 'worker did not start; retrying');
				await untilAborted(Bun.sleep(this.#options.respawnDelayMs), this.#stop.signal).catch(
					() => undefined,
				);
			}
		}
	}

	/** Starts a worker in `slot` and waits for its `ready`; the slot is idle (and serving) after. */
	async #spawn(slot: PoolSlot, signal: AbortSignal): Promise<void> {
		if (this.#disposed) throw new Error('the pool is disposed');
		const handle: WorkerHandle = new WorkerHandle({
			url: this.#options.workerUrl ?? FOLD_WORKER,
			init: {
				type: 'init',
				database: { ...this.#options.database, applicationName: `tsundoku-worker-${slot.index}` },
				rules: this.#options.rules,
				engineLibraryPath: this.#options.engineLibraryPath,
				snapshotSteps: this.#options.snapshotSteps,
			},
			startTimeoutMs: this.#options.startTimeoutMs,
			onMessage: (message) => this.#onMessage(slot, handle, message),
			onCrash: (error) => this.#crashed(slot, handle, error),
		});
		slot.handle = handle;
		slot.state = 'starting';
		try {
			await handle.start(signal);
		} catch (error) {
			if (slot.handle === handle) {
				slot.handle = undefined;
				slot.state = 'dead';
			}
			throw error;
		}
		slot.state = 'idle';
		const next = this.#queue.shift();
		if (next) this.#dispatch(slot, next);
	}

	/** Stops accepting folds and waits for those running or queued to finish. */
	async drain(signal: AbortSignal): Promise<void> {
		this.#accepting = false;
		while (!signal.aborted && !this.#isIdle()) {
			await untilAborted(
				new Promise<void>((resolve) => this.#idleWaiters.push(resolve)),
				signal,
			).catch(() => undefined);
		}
	}

	#isIdle(): boolean {
		return this.#queue.length === 0 && this.#slots.every((slot) => slot.running === undefined);
	}

	#notifyIdle(): void {
		if (!this.#isIdle()) return;
		for (const resolve of this.#idleWaiters.splice(0)) resolve();
	}

	check(): Promise<HealthResult> {
		const alive = this.#slots.filter((s) => s.state === 'idle' || s.state === 'busy').length;
		const detail = `${alive}/${this.#options.size} workers alive`;
		return Promise.resolve(
			alive * 2 >= this.#options.size ? { ok: true, detail } : { ok: false, detail },
		);
	}

	async [Symbol.asyncDispose](): Promise<void> {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#stop.abort();
		this.#accepting = false;
		this.#detachGauge?.();
		for (const entry of this.#queue.splice(0)) entry.resolve(err(new ServiceUnavailable()));
		const pids: Array<number | undefined> = [];
		for (const slot of this.#slots) {
			const { running } = slot;
			if (running) {
				pids.push(running.pid);
				this.#settle(running, err(new ServiceUnavailable()));
				this.#release(running);
				slot.running = undefined;
			}
		}
		// A query still running would outlive its worker: cancel the backends, then terminate.
		await Promise.all(pids.map((pid) => this.#cancelBackend(pid)));
		const handles = this.#slots.flatMap((slot) => (slot.handle ? [slot.handle] : []));
		for (const slot of this.#slots) {
			slot.handle = undefined;
			slot.state = 'dead';
		}
		// Each worker closes its own pool (a terminated thread leaves connections to the server's
		// timeouts); one that does not answer by the bound is terminated.
		await Promise.all(
			handles.map((handle) => handle.close(this.#options.database.closeTimeoutS * 1000)),
		);
		this.#notifyIdle();
	}
}
