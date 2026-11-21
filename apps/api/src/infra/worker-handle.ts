import { untilAborted } from '@tsundoku/lib/abort';
import type { InboundMessage, OutboundMessage, WorkerHandleOptions } from '#src/infra/types.ts';

/**
 * One Bun Worker and its start-up handshake: the worker says `online` once its handler is
 * installed (a message sent earlier is lost), is sent `init`, and answers `ready` or `failed`.
 * After that its messages go to `onMessage`, and an uncaught throw in it (trap 40) to `onCrash`.
 */
export class WorkerHandle {
	#options: WorkerHandleOptions;
	#worker: Worker | undefined;
	#ready: { resolve: () => void; reject: (error: Error) => void } | undefined;
	#closed: (() => void) | undefined;

	/** Spawns nothing: `start` does. */
	constructor(options: WorkerHandleOptions) {
		this.#options = options;
	}

	/** Spawns the worker and waits for `ready`; a worker that does not get there is terminated. */
	async start(signal: AbortSignal): Promise<void> {
		const worker = new Worker(this.#options.url);
		this.#worker = worker;
		const ready = new Promise<void>((resolve, reject) => (this.#ready = { resolve, reject }));
		worker.onmessage = (event: MessageEvent<OutboundMessage>) => this.#receive(event.data);
		worker.onerror = (event: ErrorEvent) => {
			// Handled here: left alone, the error would be raised on the parent as an uncaught one.
			event.preventDefault();
			const error = event.error ?? new Error(event.message);
			if (this.#ready) this.#ready.reject(error);
			else this.#options.onCrash(error);
		};
		try {
			await untilAborted(
				ready,
				AbortSignal.any([signal, AbortSignal.timeout(this.#options.startTimeoutMs)]),
			);
		} catch (error) {
			this.terminate();
			throw error;
		}
		this.#ready = undefined;
	}

	send(message: InboundMessage): void {
		this.#worker?.postMessage(message);
	}

	/**
	 * Asks the worker to close its database and waits for its `closed`, at most `timeoutMs`, then
	 * ends the thread either way: a worker that never answers is terminated at the bound.
	 */
	async close(timeoutMs: number): Promise<void> {
		if (this.#worker === undefined) return;
		// Not through the handshake: there is no database to close, and `closed` may never come.
		if (this.#ready !== undefined) return this.terminate();
		const closed = new Promise<void>((resolve) => (this.#closed = resolve));
		this.send({ type: 'close' });
		try {
			await untilAborted(closed, AbortSignal.timeout(timeoutMs));
		} catch {
			// Past the bound: the thread is ended below, its connections drop with it.
		} finally {
			this.#closed = undefined;
			this.terminate();
		}
	}

	/** Ends the thread. A query it is running goes on running (trap 38): cancel its backend first. */
	terminate(): void {
		this.#worker?.terminate();
		this.#worker = undefined;
		this.#ready?.reject(new Error('the worker was terminated'));
		// A late `onerror` must reach `onCrash`, not a handshake that is over.
		this.#ready = undefined;
	}

	#receive(message: OutboundMessage): void {
		switch (message.type) {
			case 'online':
				return this.send(this.#options.init);
			case 'ready':
				return this.#ready?.resolve();
			case 'closed':
				return this.#closed?.();
			case 'failed':
				return this.#ready?.reject(new Error(`the worker failed to start: ${message.message}`));
			default:
				return this.#options.onMessage(message);
		}
	}
}
