import type { MiddlewareHandler } from 'hono';
import { ServiceUnavailable } from '@tsundoku/lib/errors';
import type { LoadShedder } from '#src/infra/load-shedder.ts';
import type { Priority } from '#src/infra/types.ts';
import { problemResponse } from '#src/shared/http/problem.ts';
import type { AppEnv } from '#src/shared/http/types.ts';

/** A probe that is refused makes the platform restart a busy but healthy instance. */
const NEVER_SHED = new Set(['/healthz', '/readyz']);

/** What a client cannot do without comes first: its facts, its sync, staying signed in. */
export function priorityOf(method: string, path: string): Priority {
	if (path === '/facts' || path === '/sync/pull' || path.startsWith('/auth/')) return 'critical';
	if (path.endsWith('/retrospective') || (method === 'POST' && path.endsWith('/draft')))
		return 'low';
	return 'normal';
}

/** Answers 503 to what the shedder refuses, before anything about the request is read. */
export function shedLoad(shedder: Pick<LoadShedder, 'admit'>): MiddlewareHandler<AppEnv> {
	return async (c, next) => {
		if (NEVER_SHED.has(c.req.path)) return next();
		const end = shedder.admit(priorityOf(c.req.method, c.req.path));
		if (end === undefined) {
			// 1 to 3 s, so the refused do not all come back together.
			c.header('retry-after', String(1 + Math.floor(Math.random() * 3)));
			return problemResponse(c, new ServiceUnavailable('The server is busy. Try again shortly.'));
		}
		try {
			await next();
		} finally {
			end();
		}
	};
}
