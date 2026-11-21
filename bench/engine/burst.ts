// A burst of fold requests through the WorkerPool, cold (no snapshots) and then warm (yesterday's
// snapshot exists), for several pool sizes; plus the pool's round trip at low load. Needs the
// goals `seed.ts` wrote in the database DATABASE_URL names. See README.md.
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { SQL } from 'bun';
import { BunSqlDatabase } from '@tsundoku/db';
import { DEFAULT_RULES } from '@tsundoku/engines';
import { loadEnv } from '@tsundoku/lib/config';
import { silentLogger } from '@tsundoku/lib/log';
import { Env } from '../../apps/api/src/bootstrap/config.ts';
import { WorkerPool } from '../../apps/api/src/infra/worker-pool.ts';
import type { FoldTask } from '../../apps/api/src/infra/types.ts';
import { todayFor } from './facts.ts';

const REQUESTS = Number(Bun.argv[2] ?? 2000);
const DAYS = 90;
const TODAY = todayFor(DAYS);
const cores = navigator.hardwareConcurrency;
const SIZES = [1, 4, 8, Math.max(1, cores - 2)].filter((n, i, all) => all.indexOf(n) === i);
const LOW_LOAD_REQUESTS = 200;

const ownerUrl = Bun.env['DATABASE_MIGRATION_URL']!;
const appUrl = Bun.env['DATABASE_URL']!;
const env = loadEnv(Env, {
	DATABASE_URL: appUrl,
	VALKEY_URL: 'redis://127.0.0.1:1',
	AUTH_SECRET: 'x'.repeat(32),
	OBSERVABILITY_LEVEL: 'off',
});
const owner = new SQL({ url: ownerUrl, max: 2 });
const app = new BunSqlDatabase({
	url: appUrl,
	poolMax: 2,
	idleTimeoutS: 5,
	connectTimeoutS: 5,
	closeTimeoutS: 5,
	maxLifetimeS: env.DB_MAX_LIFETIME_S,
	checkTimeoutMs: 1000,
	slowQueryMs: 60_000,
	logger: silentLogger(),
});
const never = new AbortController().signal;

const goals = (await owner`select user_id as "userId", goal_id as "goalId" from fact where type = 'goal.created' limit ${REQUESTS}`) as Array<{
	userId: string;
	goalId: string;
}>;
if (goals.length < REQUESTS) throw new Error(`seed ${REQUESTS} goals first: found ${goals.length}`);
const tasks: FoldTask[] = goals.map((g) => ({ ...g, today: TODAY }));

const makePool = (size: number) =>
	new WorkerPool({
		size,
		queueMax: REQUESTS * 2,
		foldTimeoutMs: 60_000,
		killGraceMs: env.WORKER_KILL_GRACE_MS,
		startTimeoutMs: env.WORKER_START_TIMEOUT_MS,
		snapshotSteps: env.FOLD_SNAPSHOT_STEPS,
		database: {
			url: appUrl,
			poolMax: env.WORKER_DB_POOL_MAX,
			idleTimeoutS: env.DB_IDLE_TIMEOUT_S,
			connectTimeoutS: env.DB_CONNECT_TIMEOUT_S,
			closeTimeoutS: env.DB_CLOSE_TIMEOUT_S,
			maxLifetimeS: env.DB_MAX_LIFETIME_S,
			limits: { statementTimeoutMs: 120_000, lockTimeoutMs: 0, idleInTransactionTimeoutMs: 120_000 },
		},
		rules: DEFAULT_RULES,
		control: app.control,
		logger: silentLogger(),
	});

const percentile = (sorted: number[], q: number) =>
	sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;

/** The most worker connections Postgres reported at once, sampled while `work` runs. */
async function withConnectionPeak<T>(work: () => Promise<T>): Promise<{ value: T; peak: number }> {
	let peak = 0;
	let running = true;
	const sampler = (async () => {
		while (running) {
			const rows = await owner`select count(*)::int as n from pg_stat_activity where application_name like 'tsundoku-worker-%'`;
			peak = Math.max(peak, Number(rows[0]!.n));
			await Bun.sleep(15);
		}
	})();
	try {
		return { value: await work(), peak };
	} finally {
		running = false;
		await sampler;
	}
}

async function burst(pool: WorkerPool) {
	const histogram = monitorEventLoopDelay({ resolution: 5 });
	const latencies: number[] = [];
	let failed = 0;
	histogram.enable();
	const t0 = performance.now();
	const { peak } = await withConnectionPeak(() =>
		Promise.all(
			tasks.map(async (task) => {
				const began = performance.now();
				const result = await pool.run(task, never);
				latencies.push(performance.now() - began);
				if (!result.ok) failed++;
			}),
		),
	);
	const wall = performance.now() - t0;
	histogram.disable();
	latencies.sort((a, b) => a - b);
	return {
		wallMs: wall,
		perSecond: (tasks.length / wall) * 1000,
		p50: percentile(latencies, 0.5),
		p99: percentile(latencies, 0.99),
		loopP99: histogram.percentile(99) / 1e6,
		loopMax: histogram.max / 1e6,
		peak,
		failed,
	};
}

/** One request at a time: the pool's round trip with nothing queued. */
async function lowLoad(pool: WorkerPool, offset: number) {
	const times: number[] = [];
	for (let i = 0; i < LOW_LOAD_REQUESTS; i++) {
		const began = performance.now();
		const result = await pool.run(tasks[(offset + i) % tasks.length]!, never);
		if (!result.ok) throw result.error;
		times.push(performance.now() - began);
	}
	times.sort((a, b) => a - b);
	return { p50: percentile(times, 0.5), p99: percentile(times, 0.99) };
}

const row = (cells: Array<string | number>) => cells.join(' | ');
const fixed = (n: number, digits = 1) => n.toFixed(digits);

console.log(`burst of ${REQUESTS} distinct goals, ${DAYS} days each, today ${TODAY}, ${cores} threads`);
console.log(
	row(['workers', 'run', 'wall ms', 'req/s', 'p50 ms', 'p99 ms', 'loop p99 ms', 'loop max ms', 'pg conns', 'failed']),
);
for (const size of SIZES) {
	const pool = makePool(size);
	await pool.start(AbortSignal.timeout(20_000));
	await owner`truncate goal_snapshot`;
	for (const run of ['cold', 'warm'] as const) {
		const r = await burst(pool);
		console.log(
			row([size, run, fixed(r.wallMs, 0), fixed(r.perSecond, 0), fixed(r.p50), fixed(r.p99), fixed(r.loopP99, 2), fixed(r.loopMax, 1), r.peak, r.failed]),
		);
	}
	await pool[Symbol.asyncDispose]();
}

console.log(`\nround trip at low load (one request at a time, ${LOW_LOAD_REQUESTS} requests, 1 worker)`);
console.log(row(['run', 'p50 ms', 'p99 ms']));
const pool = makePool(1);
await pool.start(AbortSignal.timeout(20_000));
await owner`truncate goal_snapshot`;
const cold = await lowLoad(pool, 0);
console.log(row(['cold', fixed(cold.p50, 2), fixed(cold.p99, 2)]));
const warm = await lowLoad(pool, 0);
console.log(row(['warm', fixed(warm.p50, 2), fixed(warm.p99, 2)]));
await pool[Symbol.asyncDispose]();
await app[Symbol.asyncDispose]();
await owner.close();
