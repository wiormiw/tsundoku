// The real fold worker, except a task for CRASH_GOAL kills it with an uncaught throw (trap 40).
declare const self: Worker;

await import('#src/workers/fold.worker.ts');
const real = self.onmessage!;
self.onmessage = (event: MessageEvent) => {
	if (event.data.type === 'fold' && event.data.goalId === event.data.userId) {
		// Rethrown outside the handler so it is uncaught: the parent's `error` event fires.
		queueMicrotask(() => {
			throw new Error('boom from fold worker');
		});
		return;
	}
	real.call(self, event);
};
