import { Hono } from 'hono';
import {
	AnswersBody,
	HelpBody,
	HelpView,
	SaveAttemptBody,
	SelfScoreBody,
	TrialAttemptView,
	TrialRecordView,
} from '@tsundoku/contracts';
import { mapOk } from '@tsundoku/lib/result';
import { signedIn } from '#src/middleware/session.ts';
import { jsonBody } from '#src/middleware/validate.ts';
import type { TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';
import { answerAttempt } from '#src/modules/trials/use-cases/answer-attempt.ts';
import { discardAttempt } from '#src/modules/trials/use-cases/discard-attempt.ts';
import { getHelp } from '#src/modules/trials/use-cases/get-help.ts';
import { getRecord } from '#src/modules/trials/use-cases/get-record.ts';
import { regradeAttempt } from '#src/modules/trials/use-cases/regrade-attempt.ts';
import { requestHelp } from '#src/modules/trials/use-cases/request-help.ts';
import { saveAttempt } from '#src/modules/trials/use-cases/save-attempt.ts';
import { selfScoreAttempt } from '#src/modules/trials/use-cases/self-score-attempt.ts';
import { startAttempt } from '#src/modules/trials/use-cases/start-attempt.ts';
import { submitAttempt } from '#src/modules/trials/use-cases/submit-attempt.ts';
import { noContent, respond } from '#src/shared/http/reply.ts';
import { problemResponse } from '#src/shared/http/problem.ts';
import { requireUser } from '#src/shared/http/session.ts';
import type { AppEnv } from '#src/shared/http/types.ts';

export function trialsRouter(deps: TrialsModuleDeps) {
	return new Hono<AppEnv>()
		.get('/goals/:id/trials', signedIn, async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, goalId: c.req.param('id') };
			return respond(c, await getRecord(deps, input, c.var.signal), TrialRecordView);
		})
		.post('/goals/:id/milestones/:mid/attempts', signedIn, async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, goalId: c.req.param('id'), milestoneId: c.req.param('mid') };
			const started = await startAttempt(deps, input, c.var.signal);
			const status = started.ok && started.value.created ? 201 : 200;
			return respond(
				c,
				mapOk(started, (s) => s.attempt),
				TrialAttemptView,
				status,
			);
		})
		.put('/attempts/:aid', signedIn, jsonBody(SaveAttemptBody), async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, attemptId: c.req.param('aid'), body: c.req.valid('json') };
			return respond(c, await saveAttempt(deps, input, c.var.signal), TrialAttemptView);
		})
		.post('/attempts/:aid/submit', signedIn, async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, attemptId: c.req.param('aid') };
			return respond(c, await submitAttempt(deps, input, c.var.signal), TrialAttemptView, 202);
		})
		.post('/attempts/:aid/answers', signedIn, jsonBody(AnswersBody), async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, attemptId: c.req.param('aid'), body: c.req.valid('json') };
			return respond(c, await answerAttempt(deps, input, c.var.signal), TrialAttemptView, 202);
		})
		.post('/attempts/:aid/regrade', signedIn, async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, attemptId: c.req.param('aid') };
			return respond(c, await regradeAttempt(deps, input, c.var.signal), TrialAttemptView, 202);
		})
		.post('/attempts/:aid/self-score', signedIn, jsonBody(SelfScoreBody), async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, attemptId: c.req.param('aid'), body: c.req.valid('json') };
			return respond(c, await selfScoreAttempt(deps, input, c.var.signal), TrialAttemptView);
		})
		.post('/goals/:id/activities/:aid/help', signedIn, jsonBody(HelpBody), async (c) => {
			const { user } = requireUser(c);
			const { id: goalId, aid: activityId } = c.req.param();
			const input = { userId: user.id, goalId, activityId, body: c.req.valid('json') };
			return respond(c, await requestHelp(deps, input, c.var.signal), HelpView, 202);
		})
		.get('/help/:rid', signedIn, async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, requestId: c.req.param('rid') };
			return respond(c, await getHelp(deps, input, c.var.signal), HelpView);
		})
		.delete('/attempts/:aid', signedIn, async (c) => {
			const { user } = requireUser(c);
			const input = { userId: user.id, attemptId: c.req.param('aid') };
			const result = await discardAttempt(deps, input, c.var.signal);
			return result.ok ? noContent(c) : problemResponse(c, result.error);
		});
}
