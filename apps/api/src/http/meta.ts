import { Hono } from 'hono';
import { HealthView, ReadinessView } from '@tsundoku/contracts';
import type { HealthResult, Lifecycle } from '@tsundoku/lib/lifecycle';
import type { AppEnv } from './env.ts';
import { reply } from './reply.ts';

/**
 * `/healthz` while the process runs, and never touches a dependency: a database blip must not get
 * the process restarted. `/readyz` once started, and while every dependency check passes.
 */
export function healthRoutes(options: {
	lifecycle: Lifecycle;
	checks: () => Promise<Record<string, HealthResult>>;
}) {
	return new Hono<AppEnv>()
		.get('/healthz', (c) => reply(c, HealthView, { status: 'ok' }))
		.get('/readyz', async (c) => {
			// Starting counts too: nothing should be routed here before the resources are up.
			if (!options.lifecycle.isReady()) return reply(c, ReadinessView, { status: 'draining' }, 503);

			let flags: Record<string, boolean>;
			try {
				const results = await options.checks();
				// One boolean per check beside the status; a detail could carry a host or a message.
				flags = Object.fromEntries(Object.entries(results).map(([name, r]) => [name, r.ok]));
			} catch {
				// Unknown health is not health.
				return reply(c, ReadinessView, { status: 'degraded' }, 503);
			}
			// The status goes last, so a check named `status` can't overwrite it.
			if (!Object.values(flags).every(Boolean)) {
				return reply(c, ReadinessView, { ...flags, status: 'degraded' }, 503);
			}
			return reply(c, ReadinessView, { ...flags, status: 'ready' });
		});
}
