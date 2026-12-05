import { Hono } from 'hono';
import { RetrospectiveView, StateView, TodayView } from '@tsundoku/contracts';
import type { ProgressModuleDeps } from '#src/modules/progress/progress.types.ts';
import { getRetrospective } from '#src/modules/progress/use-cases/get-retrospective.ts';
import { getState } from '#src/modules/progress/use-cases/get-state.ts';
import { getToday } from '#src/modules/progress/use-cases/get-today.ts';
import { respond } from '#src/shared/http/reply.ts';
import { requireUser } from '#src/shared/http/session.ts';
import type { AppEnv } from '#src/shared/http/types.ts';

export function progressRouter(deps: ProgressModuleDeps) {
	return new Hono<AppEnv>()
		.get('/goals/:id/state', async (c) => {
			const { user } = requireUser(c);
			const goalId = c.req.param('id');
			return respond(c, await getState(deps, { userId: user.id, goalId }, c.var.signal), StateView);
		})
		.get('/goals/:id/retrospective', async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, goalId: c.req.param('id') };
			return respond(c, await getRetrospective(deps, input, c.var.signal), RetrospectiveView);
		})
		.get('/today', async (c) => {
			const { user } = requireUser(c);
			return respond(c, await getToday(deps, user.id, c.var.signal), TodayView);
		});
}
