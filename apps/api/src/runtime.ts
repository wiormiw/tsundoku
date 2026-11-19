import type { Hono } from 'hono';
import { ResourceStack, type HealthResult, type Lifecycle } from '@tsundoku/lib/lifecycle';
import type { Logger } from '@tsundoku/lib/log';
import { createApp } from '#src/app.ts';
import type { Env } from '#src/config.ts';
import type { AppContainer } from '#src/container.ts';
import type { AppEnv } from '#src/http/env.ts';

/** Room for each connect timeout to run out and report before the deadline cuts in. */
const STARTUP_SLACK_MS = 2000;

export interface Started {
	app: Hono<AppEnv>;
	resources: ResourceStack;
	env: Env;
	logger: Logger;
	lifecycle: Lifecycle;
}

/** Disposes the stack and says what it released, so a shutdown that raced startup is visible. */
async function release(stack: ResourceStack, logger: Logger): Promise<void> {
	const resources = [...stack.names()];
	await stack[Symbol.asyncDispose]();
	logger.info({ resources }, 'resources disposed');
}

/**
 * Wraps the readiness checks so a dependency going bad is logged, which `/readyz` hides on
 * purpose (the wire carries flags only). It logs on a change per check, not on every probe: a
 * probe every few seconds would otherwise repeat the same line for the whole outage.
 */
export function logReadinessChanges(
	checks: () => Promise<Record<string, HealthResult>>,
	logger: Logger,
): () => Promise<Record<string, HealthResult>> {
	const log = logger.child({ component: 'readiness' });
	// Absent means "not seen yet", which counts as healthy so a healthy start logs nothing.
	const failing = new Set<string>();
	const transition = (name: string, ok: boolean, onFail: () => void) => {
		if (ok && failing.delete(name)) log.info({ check: name }, 'readiness check recovered');
		else if (!ok && !failing.has(name)) {
			failing.add(name);
			onFail();
		}
	};
	return async () => {
		let results: Record<string, HealthResult>;
		try {
			results = await checks();
		} catch (error) {
			transition('(checks)', false, () => log.error({ err: error }, 'readiness checks threw'));
			throw error;
		}
		transition('(checks)', true, () => {});
		for (const [name, result] of Object.entries(results)) {
			transition(name, result.ok, () =>
				log.warn({ check: name, detail: result.detail }, 'readiness check failing'),
			);
		}
		return results;
	};
}

/**
 * Starts the resources in order, each awaited before the next, then builds the app over them.
 * Telemetry is not here: it is created before this, so signals are handled from the first
 * moment, and it is disposed last by `main`. If a resource fails to start, or shutdown begins
 * while it does, what already started is released before the error propagates.
 */
export async function start(container: Pick<AppContainer, 'get'>): Promise<Started> {
	const env = container.get('env');
	const logger = container.get('logger');
	const lifecycle = container.get('lifecycle');
	const resources = new ResourceStack();
	// Each resource's own connect timeout bounds it; this is the backstop for all of them.
	const signal = lifecycle.linkedSignal(
		env.DB_CONNECT_TIMEOUT_S * 1000 + env.VALKEY_CONNECT_TIMEOUT_MS + STARTUP_SLACK_MS,
	);

	try {
		for (const name of ['runtimeMetrics', 'database', 'valkey'] as const) {
			const resource = container.get(name);
			try {
				await resources.add(resource, signal);
			} catch (error) {
				// A resource that failed to start is not in the stack, so it is released here.
				await resource[Symbol.asyncDispose]().catch(() => undefined);
				throw error;
			}
			logger.debug({ resource: resource.name }, 'resource started');
		}
		// A signal after the last add has begun shutdown, whose `stop` can't see this stack yet.
		signal.throwIfAborted();

		const app = createApp({
			logger,
			lifecycle,
			checks: logReadinessChanges(
				() => resources.checkAll(lifecycle.linkedSignal(env.REQUEST_TIMEOUT_MS)),
				logger,
			),
			budgetMs: env.REQUEST_TIMEOUT_MS,
			debugRoutes: env.DEBUG_ROUTES,
		});
		return { app, resources, env, logger, lifecycle };
	} catch (error) {
		try {
			await release(resources, logger);
		} catch (releaseError) {
			logger.error({ err: releaseError }, 'releasing after a failed start failed');
		}
		throw error;
	}
}

/** What `listen` and `stop` need of the server. */
export interface Served {
	stop(closeActive?: boolean): Promise<void>;
}

/** Starts the server. If it can't (the port is taken), what `start` built is released. */
export async function listen<S extends Served>(options: {
	serve: () => S;
	started: Started;
}): Promise<S> {
	const { started } = options;
	try {
		return options.serve();
	} catch (error) {
		started.lifecycle.abort('could not listen');
		await release(started.resources, started.logger);
		throw error;
	}
}

/**
 * Drain, abort, release, in that order. Called once, by the signal handler. Readiness fails at
 * once, but the server keeps accepting for `preStopMs` so a load balancer that has not yet seen
 * that stops sending first. `started` is undefined when shutdown began during startup: `start`
 * releases what it built itself.
 */
export async function stop(options: {
	reason: string;
	server: Served;
	started: Started | undefined;
	lifecycle: Pick<Lifecycle, 'beginDraining' | 'abort' | 'markStopped'>;
	preStopMs: number;
	drainMs: number;
}): Promise<void> {
	const { reason, server, started, lifecycle } = options;
	// One drain window, measured once: the server and the resources share it, so the worst case is
	// preStop + drain, however the time is split between them.
	const drainEnd = performance.now() + options.preStopMs + options.drainMs;
	// Whatever fails, the steps after it still run: a resource left open is cut off at exit. The
	// first failure is thrown at the end, the rest are logged.
	const failures: unknown[] = [];
	const attempt = async (work: () => Promise<void>, what: string) => {
		try {
			await work();
		} catch (error) {
			failures.push(error);
			started?.logger.error({ err: error }, `${what} failed`);
		}
	};

	try {
		lifecycle.beginDraining(reason);
		await attempt(async () => {
			await Bun.sleep(options.preStopMs);
			let timer: Timer | undefined;
			const windowClosed = new Promise<false>((resolve) => {
				timer = setTimeout(() => resolve(false), options.drainMs);
			});
			try {
				const drained = await Promise.race([server.stop().then(() => true as const), windowClosed]);
				// Requests still running past the window are cut off, so nothing uses what is released.
				if (!drained) await server.stop(true);
			} finally {
				clearTimeout(timer);
			}
		}, 'stopping the server');

		lifecycle.abort(reason);
		if (started) {
			await attempt(
				() =>
					started.resources.drainAll(
						AbortSignal.timeout(Math.max(0, drainEnd - performance.now())),
					),
				'draining resources',
			);
			await attempt(() => release(started.resources, started.logger), 'releasing resources');
		}
	} finally {
		lifecycle.markStopped();
	}
	if (failures.length > 0) throw failures[0];
}
