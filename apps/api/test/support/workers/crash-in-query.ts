import { SQL } from 'bun';
import { appDatabaseUrl } from '../infra.ts';

// The real fold worker, except a fold starts a 60 s query, reports its backend, then dies by an
// uncaught throw: the query would outlive the thread unless the pool cancels its backend.
declare const self: Worker;

await import('#src/workers/fold.worker.ts');
const real = self.onmessage!;
self.onmessage = (event: MessageEvent) => {
	const m = event.data;
	if (m.type !== 'fold') return real.call(self, event);
	const sql = new SQL({
		url: appDatabaseUrl,
		max: 1,
		connection: { application_name: 'tsundoku-crash-query' },
	});
	void (async () => {
		const rows = await sql`select pg_backend_pid() as pid`;
		postMessage({ type: 'started', taskId: m.taskId, pid: rows[0].pid });
		void sql`select pg_sleep(60)`.catch(() => undefined);
		await Bun.sleep(100);
		queueMicrotask(() => {
			throw new Error('boom in query');
		});
	})();
};
