import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import * as v from 'valibot';
import { PayloadTooLarge, ValidationFailed } from '@tsundoku/lib/errors';
import { untilAborted } from '@tsundoku/lib/abort';
import type { HealthResult, Lifecycle } from '@tsundoku/lib/lifecycle';
import type { Logger } from '@tsundoku/lib/log';
import type { AppEnv } from '#src/http/env.ts';
import { healthRoutes } from '#src/http/meta.ts';
import { notFound, problemHandler, problemResponse } from '#src/http/problem.ts';
import { requestContext } from '#src/http/request-context.ts';

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_DEBUG_SLEEP_MS = 30_000;

export interface AppDeps {
	logger: Logger;
	lifecycle: Lifecycle;
	checks: () => Promise<Record<string, HealthResult>>;
	budgetMs: number;
	/** Mounts routes that provoke failures; off outside tests and local runs. */
	debugRoutes: boolean;
}

const security = createMiddleware<AppEnv>(async (c, next) => {
	c.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
	c.header('x-content-type-options', 'nosniff');
	c.header('referrer-policy', 'no-referrer');
	await next();
});

// Counted as the body streams in, so a chunked body is cut off too. Over it, the answer is a 413
// problem with the request id, unlike Bun's bare 413 at the server's own ceiling.
const ceiling = bodyLimit({
	maxSize: MAX_BODY_BYTES,
	onError: (c) =>
		problemResponse(c, new PayloadTooLarge(`Request body exceeds ${MAX_BODY_BYTES} bytes.`)),
});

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
		.use(security)
		.use((c, next) => ceiling(c, next))
		.route('/', healthRoutes({ lifecycle: deps.lifecycle, checks: deps.checks }));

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
