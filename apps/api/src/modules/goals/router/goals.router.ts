import { Hono } from 'hono';
import * as v from 'valibot';
import {
	ApprovePlanBody,
	CreateGoalBody,
	GoalDetailView,
	GoalView,
	ProlongGoalBody,
	RenameGoalBody,
	RevisePlanBody,
} from '@tsundoku/contracts';
import { signedIn } from '#src/middleware/session.ts';
import { jsonBody } from '#src/middleware/validate.ts';
import type { GoalsModuleDeps } from '#src/modules/goals/goals.types.ts';
import { approvePlan } from '#src/modules/goals/use-cases/approve-plan.ts';
import { createGoal } from '#src/modules/goals/use-cases/create-goal.ts';
import { endGoal } from '#src/modules/goals/use-cases/end-goal.ts';
import { getGoal } from '#src/modules/goals/use-cases/get-goal.ts';
import { listGoals } from '#src/modules/goals/use-cases/list-goals.ts';
import { prolongGoal } from '#src/modules/goals/use-cases/prolong-goal.ts';
import { renameGoal } from '#src/modules/goals/use-cases/rename-goal.ts';
import { revisePlan } from '#src/modules/goals/use-cases/revise-plan.ts';
import { respond } from '#src/shared/http/reply.ts';
import { requireUser } from '#src/shared/http/session.ts';
import type { AppEnv } from '#src/shared/http/types.ts';

const GoalList = v.array(GoalView);

export function goalsRouter(deps: GoalsModuleDeps) {
	return new Hono<AppEnv>()
		.post('/goals', signedIn, jsonBody(CreateGoalBody), async (c) => {
			const { user } = requireUser(c);
			const body = c.req.valid('json');
			return respond(
				c,
				await createGoal(deps, { userId: user.id, body }, c.var.signal),
				GoalView,
				201,
			);
		})
		.get('/goals', async (c) => {
			const { user } = requireUser(c);
			return respond(c, await listGoals(deps, user.id, c.var.signal), GoalList);
		})
		.get('/goals/:id', async (c) => {
			const { user } = requireUser(c);
			const goalId = c.req.param('id');
			return respond(
				c,
				await getGoal(deps, { userId: user.id, goalId }, c.var.signal),
				GoalDetailView,
			);
		})
		.post('/goals/:id/plan', signedIn, jsonBody(ApprovePlanBody), async (c) => {
			const { user } = requireUser(c);
			const goalId = c.req.param('id');
			const body = c.req.valid('json');
			return respond(
				c,
				await approvePlan(deps, { userId: user.id, goalId, body }, c.var.signal),
				GoalDetailView,
			);
		})
		.post('/goals/:id/rename', signedIn, jsonBody(RenameGoalBody), async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, goalId: c.req.param('id'), body: c.req.valid('json') };
			return respond(c, await renameGoal(deps, input, c.var.signal), GoalDetailView);
		})
		.post('/goals/:id/revision', signedIn, jsonBody(RevisePlanBody), async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, goalId: c.req.param('id'), body: c.req.valid('json') };
			return respond(c, await revisePlan(deps, input, c.var.signal), GoalDetailView);
		})
		.post('/goals/:id/prolong', signedIn, jsonBody(ProlongGoalBody), async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, goalId: c.req.param('id'), body: c.req.valid('json') };
			return respond(c, await prolongGoal(deps, input, c.var.signal), GoalDetailView);
		})
		.post('/goals/:id/end', signedIn, async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, goalId: c.req.param('id') };
			return respond(c, await endGoal(deps, input, c.var.signal), GoalDetailView);
		});
}
