import { SQL } from 'bun';
import { appDatabaseUrl } from '../infra.ts';

// The real fold worker, except a fold runs a 60 s query that it never cancels and never answers:
// the pool can only get rid of it by cancelling the backend and killing the thread.
declare const self: Worker;

await import('#src/workers/fold.worker.ts');
const real = self.onmessage!;
let sql: SQL | undefined;
self.onmessage = (event: MessageEvent) => {
	const m = event.data;
	if (m.type === 'cancel') return;
	if (m.type !== 'fold') return real.call(self, event);
	sql = new SQL({
		url: appDatabaseUrl,
		max: 1,
		connection: { application_name: 'tsundoku-deaf-fold' },
	});
	void (async () => {
		const rows = await sql!`select pg_backend_pid() as pid`;
		postMessage({ type: 'started', taskId: m.taskId, pid: rows[0].pid });
		await sql!`select pg_sleep(60)`.catch(() => undefined);
	})();
};
