import * as v from 'valibot';
import { asUser, enqueueJobs } from '@tsundoku/db';
import { Uuid, type TrialAttemptView } from '@tsundoku/contracts';
import {
	AttemptNotEditable,
	TrialIncomplete,
	TrialNotFound,
	type AppError,
} from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import {
	aiAllowed,
	findAttempt,
	updateAttempt,
} from '#src/modules/trials/repository/trials.repository.ts';
import { attemptView } from '#src/modules/trials/use-cases/attempt-view.ts';
import { nextJob } from '#src/modules/trials/use-cases/attempt-step.ts';
import type { AttemptLookup, TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';

const MS_PER_S = 1000;

/**
 * Hands the explanation and evidence in: the server's clock stops here for a timed trial. With AI
 * on, the grader is asked for follow-up questions; with it off, the draft is frozen and waits for
 * the user's own scores, so scoring time never counts against the limit.
 */
export function submitAttempt(
	deps: TrialsModuleDeps,
	{ userId, attemptId }: AttemptLookup,
	signal: AbortSignal,
): Promise<Result<TrialAttemptView, AppError>> {
	return asUser(
		deps.database,
		{ userId, signal, operation: 'trials.submit', logger: deps.logger },
		async (tx): Promise<Result<TrialAttemptView, AppError>> => {
			const row = v.is(Uuid, attemptId) ? await findAttempt(tx, userId, attemptId) : undefined;
			if (row === undefined) return err(new TrialNotFound());
			if (row.state !== 'drafting' || row.submittedAt !== null)
				return err(new AttemptNotEditable());
			if (row.explanation.trim() === '' || row.evidence == null) return err(new TrialIncomplete());
			const aiOn = deps.llm.enabled && (await aiAllowed(tx, userId));
			const submittedAt = new Date(deps.clock.now().epochMilliseconds);
			const timeTakenS = Math.round((submittedAt.getTime() - row.startedAt.getTime()) / MS_PER_S);
			const saved = await updateAttempt(tx, userId, row.id, ['drafting'], {
				...(aiOn ? { state: 'asking' as const } : {}),
				submittedAt,
				timeTakenS,
			});
			if (saved === undefined) return err(new AttemptNotEditable());
			if (aiOn) await enqueueJobs(tx, [nextJob(userId, row.id, 'asking')]);
			return ok(attemptView(saved));
		},
	);
}
