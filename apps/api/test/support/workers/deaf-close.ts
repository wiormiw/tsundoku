// The real fold worker, except it never answers `close`: the parent must end it at its bound.
declare const self: Worker;

await import('#src/workers/fold.worker.ts');
const real = self.onmessage!;
self.onmessage = (event: MessageEvent) => {
	if (event.data.type === 'close') return;
	real.call(self, event);
};
