import { Hono } from 'hono';
import { DraftView, RequestDraftBody } from '@tsundoku/contracts';
import { signedIn } from '#src/middleware/session.ts';
import { jsonBody } from '#src/middleware/validate.ts';
import type { PlannerModuleDeps } from '#src/modules/planner/planner.types.ts';
import { getDraft } from '#src/modules/planner/use-cases/get-draft.ts';
import { requestDraft } from '#src/modules/planner/use-cases/request-draft.ts';
import { respond } from '#src/shared/http/reply.ts';
import { requireUser } from '#src/shared/http/session.ts';
import type { AppEnv } from '#src/shared/http/types.ts';

export function plannerRouter(deps: PlannerModuleDeps) {
	return new Hono<AppEnv>()
		.post('/goals/:id/draft', signedIn, jsonBody(RequestDraftBody), async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, goalId: c.req.param('id'), body: c.req.valid('json') };
			return respond(c, await requestDraft(deps, input, c.var.signal), DraftView, 202);
		})
		.get('/goals/:id/draft', async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, goalId: c.req.param('id') };
			return respond(c, await getDraft(deps, input, c.var.signal), DraftView);
		});
}
