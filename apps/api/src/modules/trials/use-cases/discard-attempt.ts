import * as v from 'valibot';
import { asUser } from '@tsundoku/db';
import { Uuid } from '@tsundoku/contracts';
import { AttemptNotEditable, TrialNotFound, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import { deleteAttempt, findAttempt } from '#src/modules/trials/repository/trials.repository.ts';
import type { AttemptLookup, TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';

/**
 * Drops an attempt that was never graded: one still drafting, one grading gave up on, or one
 * waiting for answers (with AI turned off, nothing else would ever move it on).
 */
export function discardAttempt(
	deps: TrialsModuleDeps,
	{ userId, attemptId }: AttemptLookup,
	signal: AbortSignal,
): Promise<Result<void, AppError>> {
	return asUser(
		deps.database,
		{ userId, signal, operation: 'trials.discard', logger: deps.logger },
		async (tx): Promise<Result<void, AppError>> => {
			const row = v.is(Uuid, attemptId) ? await findAttempt(tx, userId, attemptId) : undefined;
			if (row === undefined) return err(new TrialNotFound());
			const gone = await deleteAttempt(tx, userId, attemptId, [
				'drafting',
				'answering',
				'grading_failed',
			]);
			return gone ? ok(undefined) : err(new AttemptNotEditable());
		},
	);
}
