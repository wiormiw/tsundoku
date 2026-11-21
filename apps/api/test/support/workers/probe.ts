import { SQL } from 'bun';
import { trace } from '@opentelemetry/api';

// One scriptable worker for the Worker trap tests: the parent sends a command, it answers or dies.
declare const self: Worker;

let sql: SQL | undefined;
let running: ReturnType<SQL['unsafe']> | undefined;

self.onmessage = async (event: MessageEvent) => {
	const m = event.data as Record<string, unknown>;
	try {
		switch (m['type']) {
			case 'connect': {
				sql = new SQL({
					url: m['url'] as string,
					max: 1,
					connectionTimeout: 3,
					connection: { application_name: m['appName'] as string },
				});
				const rows = await sql`select current_setting('application_name') as name`;
				postMessage({ type: 'connected', name: rows[0].name });
				break;
			}
			case 'sleep': {
				const started = performance.now();
				running = sql!.unsafe(`select pg_sleep(${m['seconds']})`);
				try {
					await running;
					postMessage({ type: 'slept', ms: performance.now() - started });
				} catch (error) {
					const e = error as { name?: string; code?: string; errno?: string; message?: string };
					postMessage({
						type: 'sleepFailed',
						ms: performance.now() - started,
						name: e.name,
						code: e.code,
						errno: e.errno,
						message: e.message,
					});
				}
				break;
			}
			case 'cancel':
				running?.cancel();
				postMessage({ type: 'cancelRequested' });
				break;
			case 'throw':
				throw new Error('boom from worker');
			case 'hang':
				postMessage({ type: 'hanging' });
				// A synchronous spin: the worker never reads another message.
				for (;;) {}
			case 'big':
				postMessage({
					type: 'big',
					rows: Array.from({ length: m['n'] as number }, (_, i) => ({
						id: i,
						date: '2026-01-01',
						status: 'met',
						debt: { amount: i, due: i + 1 },
					})),
					at: performance.now(),
				});
				break;
			case 'trace': {
				const span = trace.getTracer('probe').startSpan('in-worker');
				postMessage({
					type: 'trace',
					recording: span.isRecording(),
					traceId: span.spanContext().traceId,
				});
				span.end();
				break;
			}
			case 'echo':
				postMessage({ type: 'echo', value: m['value'] });
				break;
		}
	} catch (error) {
		// Rethrow outside the try so `error` fires on the parent rather than being answered.
		queueMicrotask(() => {
			throw error;
		});
	}
};
postMessage({ type: 'ready' });
