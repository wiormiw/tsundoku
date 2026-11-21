import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { SQL } from 'bun';
import { recordSpans } from '@tsundoku/lib/testing';
import { isMigrated, isPostgresReachable, ownerDatabaseUrl } from '../support/infra.ts';

const live = (await isPostgresReachable()) && (await isMigrated(ownerDatabaseUrl));

// What a Worker answers: loose on purpose, each test reads the fields it pins.
type Reply = Record<string, any>;

const workers: Worker[] = [];
const names: string[] = [];

/** A probe worker plus a mailbox: `next(type)` waits for the next message of that type. */
async function spawn() {
	const worker = new Worker(new URL('../support/workers/probe.ts', import.meta.url));
	workers.push(worker);
	const inbox: Reply[] = [];
	const waiting: Array<() => void> = [];
	const errors: ErrorEvent[] = [];
	worker.onmessage = (e: MessageEvent) => {
		inbox.push(e.data as Reply);
		for (const w of waiting.splice(0)) w();
	};
	worker.onerror = (e: ErrorEvent) => {
		errors.push(e);
		for (const w of waiting.splice(0)) w();
	};
	const next = async (type: string, timeoutMs = 5000): Promise<Reply> => {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			const i = inbox.findIndex((m) => m['type'] === type);
			if (i >= 0) return inbox.splice(i, 1)[0]!;
			if (Date.now() > deadline) throw new Error(`no '${type}' within ${timeoutMs} ms`);
			await new Promise<void>((resolve) => {
				waiting.push(resolve);
				setTimeout(resolve, 50);
			});
		}
	};
	await next('ready');
	return { worker, next, errors };
}

async function connect(w: Awaited<ReturnType<typeof spawn>>, appName: string) {
	names.push(appName);
	// The URL travels in the first message: nothing is read from the worker's own env.
	w.worker.postMessage({ type: 'connect', url: ownerDatabaseUrl, appName });
	return w.next('connected');
}

let admin: SQL | undefined;
const probe = () => (admin ??= new SQL({ url: ownerDatabaseUrl, max: 1 }));
const backends = async (appName: string) =>
	(await probe()`
		select pid, state from pg_stat_activity where application_name = ${appName}
	`) as Array<{ pid: number; state: string }>;

async function waitGone(appName: string, deadlineMs: number): Promise<number | undefined> {
	const t0 = performance.now();
	while (performance.now() - t0 < deadlineMs) {
		if ((await backends(appName)).length === 0) return performance.now() - t0;
		await Bun.sleep(25);
	}
	return undefined;
}

afterEach(async () => {
	for (const w of workers.splice(0)) w.terminate();
	// Any backend a test left behind is ended here so the next test starts clean.
	for (const n of names.splice(0)) {
		await probe()`select pg_terminate_backend(pid) from pg_stat_activity where application_name = ${n}`;
	}
});
afterAll(async () => {
	await admin?.close();
});

describe.skipIf(!live)('Bun 1.4.4 Worker behaviour the WorkerPool relies on', () => {
	test('(a) Bun.SQL works in a worker and its query is cancelled from inside it', async () => {
		const w = await spawn();
		const app = `trap-a-${crypto.randomUUID().slice(0, 8)}`;
		// The connection params are accepted: the worker's backend carries our application_name.
		expect((await connect(w, app))['name']).toBe(app);
		expect(await backends(app)).toHaveLength(1);

		w.worker.postMessage({ type: 'sleep', seconds: 30 });
		await Bun.sleep(200);
		const t0 = performance.now();
		w.worker.postMessage({ type: 'cancel' });
		const failed = await w.next('sleepFailed', 3000);
		const cancelMs = performance.now() - t0;
		console.log('(a) cancel observed', { cancelMs, failed });
		// Cancelled long before pg_sleep(30) ends, with Postgres's query_canceled.
		expect(cancelMs).toBeLessThan(2000);
		expect(failed['errno']).toBe('57014');
		// The connection survives a cancel and serves the next query.
		w.worker.postMessage({ type: 'sleep', seconds: 0.01 });
		expect((await w.next('slept'))['ms']).toBeLessThan(1000);
	});

	test('(b) terminate() with a query in flight leaves the backend running it', async () => {
		const w = await spawn();
		const app = `trap-b-${crypto.randomUUID().slice(0, 8)}`;
		await connect(w, app);
		w.worker.postMessage({ type: 'sleep', seconds: 60 });
		await Bun.sleep(300);
		const [before] = await backends(app);
		expect(before?.state).toBe('active');

		w.worker.terminate();
		// The worker is gone but its socket is not closed: the backend keeps running the query
		// to completion (pg_sleep(60)); no deadline shorter than the query frees it.
		const goneMs = await waitGone(app, 4000);
		const [after] = await backends(app);
		console.log('(b) backend after terminate, 4 s deadline', { goneMs, after });
		expect(goneMs).toBeUndefined();
		expect(after?.state).toBe('active');
		// The way out is the server: pg_cancel_backend ends the query, then the backend is idle.
		await probe()`select pg_cancel_backend(${after!.pid})`;
		await Bun.sleep(200);
		const afterCancel = await backends(app);
		console.log('(b) after pg_cancel_backend', afterCancel);
		// The query is over: the backend is gone (its socket was dead) or at least not active.
		expect(afterCancel.every((r) => r.state !== 'active')).toBe(true);
		await probe()`select pg_terminate_backend(${after!.pid})`;
		const killedMs = await waitGone(app, 3000);
		console.log('(b) after pg_terminate_backend (ms)', killedMs);
		expect(killedMs).toBeDefined();
	}, 30_000);

	test('(b2) terminate() with an idle connection frees the backend at once', async () => {
		const w = await spawn();
		const app = `trap-b2-${crypto.randomUUID().slice(0, 8)}`;
		await connect(w, app);
		w.worker.terminate();
		const goneMs = await waitGone(app, 15_000);
		console.log('(b2) idle backend gone after terminate (ms)', goneMs);
		expect(goneMs).toBeDefined();
		expect(goneMs!).toBeLessThan(2000);
	}, 30_000);

	test('(b3) cancel then terminate: backend idle before, gone after', async () => {
		const w = await spawn();
		const app = `trap-b3-${crypto.randomUUID().slice(0, 8)}`;
		await connect(w, app);
		w.worker.postMessage({ type: 'sleep', seconds: 60 });
		await Bun.sleep(300);
		w.worker.postMessage({ type: 'cancel' });
		await w.next('sleepFailed');
		const [idle] = await backends(app);
		expect(idle?.state).toBe('idle');
		w.worker.terminate();
		const goneMs = await waitGone(app, 15_000);
		console.log('(b3) cancelled-then-terminated backend gone after (ms)', goneMs);
		expect(goneMs).toBeDefined();
		expect(goneMs!).toBeLessThan(2000);
	}, 30_000);

	test('(c) an uncaught throw fires error on the parent and the worker is dead', async () => {
		const w = await spawn();
		w.worker.postMessage({ type: 'throw' });
		const deadline = Date.now() + 3000;
		while (w.errors.length === 0 && Date.now() < deadline) await Bun.sleep(10);
		console.log('(c) error events', w.errors.length, w.errors[0]?.message);
		expect(w.errors).toHaveLength(1);
		expect(w.errors[0]?.message).toContain('boom from worker');
		// Dead: it no longer answers.
		await Bun.sleep(200);
		w.worker.postMessage({ type: 'echo', value: 1 });
		await expect(w.next('echo', 500)).rejects.toThrow("no 'echo'");
	});

	test('(d) a worker that never answers is terminated and replaced', async () => {
		const w = await spawn();
		w.worker.postMessage({ type: 'hang' });
		await w.next('hanging');
		w.worker.postMessage({ type: 'echo', value: 'x' });
		await expect(w.next('echo', 400)).rejects.toThrow("no 'echo'");
		const t0 = performance.now();
		w.worker.terminate();
		const terminateMs = performance.now() - t0;
		console.log('(d) terminate of a spinning worker (ms)', terminateMs);
		expect(terminateMs).toBeLessThan(1000);
		const replacement = await spawn();
		replacement.worker.postMessage({ type: 'echo', value: 'again' });
		expect((await replacement.next('echo'))['value']).toBe('again');
	});

	test('(e) posting 100k objects: the parent pays the deserialise, a few ids cost nothing', async () => {
		const w = await spawn();
		const h = monitorEventLoopDelay({ resolution: 1 });
		h.enable();
		await Bun.sleep(100);
		const t0 = performance.now();
		w.worker.postMessage({ type: 'big', n: 100_000 });
		const big = await w.next('big', 15_000);
		const totalMs = performance.now() - t0;
		await Bun.sleep(50);
		h.disable();
		console.log('(e) 100k rows', {
			rows: big['rows'].length,
			totalMs,
			maxDelayMs: h.max / 1e6,
			p99DelayMs: h.percentile(99) / 1e6,
			meanMs: h.mean / 1e6,
		});
		expect(big['rows']).toHaveLength(100_000);
		// Not under 5 ms: the worker serialises but the parent deserialises 100k objects on
		// its own loop in one block (observed ~24 ms).
		expect(h.max / 1e6).toBeGreaterThan(5);
		expect(h.max / 1e6).toBeLessThan(500);
		const bigMax = h.max / 1e6;

		// A small result (what the pool should return: ids and a summary) stays far under 5 ms.
		const small = monitorEventLoopDelay({ resolution: 1 });
		small.enable();
		await Bun.sleep(100);
		w.worker.postMessage({ type: 'big', n: 50 });
		await w.next('big');
		await Bun.sleep(50);
		small.disable();
		console.log('(e) 50 rows maxDelayMs', small.max / 1e6);
		// Loose bound plus a ratio: the same window with a small result is far quieter.
		expect(small.max / 1e6).toBeLessThan(20);
		expect(bigMax).toBeGreaterThan(5 * (small.max / 1e6));
	});

	test('(f) an AbortSignal cannot be posted', () => {
		const w = new Worker(new URL('../support/workers/probe.ts', import.meta.url));
		workers.push(w);
		let thrown: unknown;
		try {
			w.postMessage({ type: 'echo', value: new AbortController().signal });
		} catch (error) {
			thrown = error;
		}
		console.log('(f) postMessage(signal)', thrown);
		expect(thrown).toBeDefined();
		expect((thrown as Error).name).toBe('DataCloneError');
	});

	test('(g) a worker sees no tracer provider the parent registered', async () => {
		const spans = recordSpans();
		spans.reset();
		const parentSpan = (await import('@opentelemetry/api')).trace
			.getTracer('parent')
			.startSpan('parent-check');
		const parentRecording = parentSpan.isRecording();
		parentSpan.end();
		const w = await spawn();
		w.worker.postMessage({ type: 'trace' });
		const seen = await w.next('trace');
		console.log('(g)', { parentRecording, seen });
		expect(parentRecording).toBe(true);
		expect(seen['recording']).toBe(false);
		expect(seen['traceId']).toBe('0'.repeat(32));
		expect(spans.spans().some((s) => s.name === 'in-worker')).toBe(false);
	});
});
