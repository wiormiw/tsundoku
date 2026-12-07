import * as v from 'valibot';
import { asUser, enqueueJobs, type Tx } from '@tsundoku/db';
import { Uuid, type TrialAttemptView } from '@tsundoku/contracts';
import {
	AiGradingConflict,
	AttemptNotEditable,
	TrialNotFound,
	type AppError,
} from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import { aiAllowed, findAttempt } from '#src/modules/trials/repository/trials.repository.ts';
import { attemptView } from '#src/modules/trials/use-cases/attempt-view.ts';
import type {
	AttemptLookup,
	AttemptRow,
	TrialsModuleDeps,
} from '#src/modules/trials/trials.types.ts';

/** The job that takes an attempt on from `asking` or `grading`. */
export const nextJob = (userId: string, attemptId: string, state: 'asking' | 'grading') => {
	const type = state === 'asking' ? 'trial.followups' : 'trial.grade';
	return { key: `${type}:${attemptId}`, type, payload: { userId, attemptId } } as const;
};

/**
 * One step the user takes on an attempt that the AI then carries on: found, AI on, in one of
 * `from`; `step` writes the change (and its job, in the same transaction), or refuses.
 */
export function aiStep(
	deps: TrialsModuleDeps,
	{ userId, attemptId }: AttemptLookup,
	signal: AbortSignal,
	operation: string,
	step: (tx: Tx, row: AttemptRow) => Promise<Result<AttemptRow, AppError>>,
): Promise<Result<TrialAttemptView, AppError>> {
	return asUser(
		deps.database,
		{ userId, signal, operation, logger: deps.logger },
		async (tx): Promise<Result<TrialAttemptView, AppError>> => {
			const row = v.is(Uuid, attemptId) ? await findAttempt(tx, userId, attemptId) : undefined;
			if (row === undefined) return err(new TrialNotFound());
			if (!deps.llm.enabled || !(await aiAllowed(tx, userId))) return err(new AiGradingConflict());
			const done = await step(tx, row);
			if (!done.ok) return done;
			if (done.value.state === 'asking' || done.value.state === 'grading') {
				await enqueueJobs(tx, [nextJob(userId, attemptId, done.value.state)]);
			}
			return ok(attemptView(done.value));
		},
	);
}

/** An update that found the attempt moved on is the step refused. */
export const moved = (row: AttemptRow | undefined): Result<AttemptRow, AppError> =>
	row === undefined ? err(new AttemptNotEditable()) : ok(row);
