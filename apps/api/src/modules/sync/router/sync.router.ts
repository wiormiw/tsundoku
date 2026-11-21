import { Hono } from 'hono';
import { SyncPullQuery, SyncPullView } from '@tsundoku/contracts';
import { queryParams } from '#src/middleware/validate.ts';
import type { SyncModuleDeps } from '#src/modules/sync/sync.types.ts';
import { pullFacts } from '#src/modules/sync/use-cases/pull-facts.ts';
import { respond } from '#src/shared/http/reply.ts';
import { requireUser } from '#src/shared/http/session.ts';
import type { AppEnv } from '#src/shared/http/types.ts';

export function syncRouter(deps: SyncModuleDeps) {
	return new Hono<AppEnv>().get('/sync/pull', queryParams(SyncPullQuery), async (c) => {
		const { user } = requireUser(c);
		const query = c.req.valid('query');
		return respond(
			c,
			await pullFacts(deps, { userId: user.id, ...query }, c.var.signal),
			SyncPullView,
		);
	});
}
