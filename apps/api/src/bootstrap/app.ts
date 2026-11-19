import { Hono } from 'hono';
import * as v from 'valibot';
import { ValidationFailed } from '@tsundoku/lib/errors';
import { untilAborted } from '@tsundoku/lib/abort';
import type { Lifecycle } from '@tsundoku/lib/lifecycle';
import type { Logger } from '@tsundoku/lib/log';
import type { Module } from '#src/bootstrap/types.ts';
import { notFound, problemHandler } from '#src/middleware/error-handler.ts';
import { requestContext } from '#src/middleware/request-context.ts';
import { bodyCeiling, securityHeaders } from '#src/middleware/security.ts';
import type { AppEnv } from '#src/shared/http/app-env.ts';

const MAX_DEBUG_SLEEP_MS = 30_000;

export interface AppDeps {
	logger: Logger;
	lifecycle: Lifecycle;
	modules: Module[];
	budgetMs: number;
	/** Mounts routes that provoke failures; off outside tests and local runs. */
	debugRoutes: boolean;
}

const SleepQuery = v.object({
	ms: v.pipe(
		v.string(),
		v.transform(Number),
		v.integer(),
		v.minValue(0),
		v.maxValue(MAX_DEBUG_SLEEP_MS),
	),
});

/** The HTTP surface: cross-cutting middleware around the routes. */
export function createApp(deps: AppDeps): Hono<AppEnv> {
	const app = new Hono<AppEnv>()
		.use(
			requestContext({
				budgetMs: deps.budgetMs,
				logger: deps.logger,
				lifecycle: deps.lifecycle,
				service: 'tsundoku',
			}),
		)
		.use(securityHeaders)
		.use((c, next) => bodyCeiling(c, next));
	for (const module of deps.modules) app.route('/', module.routes);

	if (deps.debugRoutes) {
		// Lets a test hold a request open to watch the deadline, a disconnect or a drain act on it.
		app.get('/_debug/sleep', async (c) => {
			const query = v.safeParse(SleepQuery, { ms: c.req.query('ms') });
			if (!query.success) {
				throw new ValidationFailed(`ms must be an integer from 0 to ${MAX_DEBUG_SLEEP_MS}.`);
			}
			await untilAborted(Bun.sleep(query.output.ms), c.var.signal);
			return c.json({ slept: query.output.ms });
		});
	}

	app.onError(problemHandler(deps.logger, deps.lifecycle.signal));
	app.notFound(notFound);
	return app;
}
