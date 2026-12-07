import * as v from 'valibot';
import { asUser } from '@tsundoku/db';
import { Uuid, type TrialAttemptView } from '@tsundoku/contracts';
import {
	AttemptNotEditable,
	EvidenceMismatch,
	TrialNotFound,
	type AppError,
} from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import { findAttempt, updateAttempt } from '#src/modules/trials/repository/trials.repository.ts';
import { attemptView } from '#src/modules/trials/use-cases/attempt-view.ts';
import type { SaveAttemptInput, TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';

/** Keeps the explanation and evidence so far; only a drafting attempt not yet handed in changes. */
export function saveAttempt(
	deps: TrialsModuleDeps,
	{ userId, attemptId, body }: SaveAttemptInput,
	signal: AbortSignal,
): Promise<Result<TrialAttemptView, AppError>> {
	return asUser(
		deps.database,
		{ userId, signal, operation: 'trials.save', logger: deps.logger },
		async (tx): Promise<Result<TrialAttemptView, AppError>> => {
			const row = v.is(Uuid, attemptId) ? await findAttempt(tx, userId, attemptId) : undefined;
			if (row === undefined) return err(new TrialNotFound());
			// Handed in for self-scoring: the clock stopped, so the draft no longer changes.
			if (row.submittedAt !== null) return err(new AttemptNotEditable());
			const { evidence: kind } = row.rubric as { evidence: string };
			if (body.evidence !== undefined && body.evidence.kind !== kind) {
				return err(new EvidenceMismatch());
			}
			const saved = await updateAttempt(tx, userId, attemptId, ['drafting'], {
				explanation: body.explanation,
				evidence: body.evidence ?? null,
			});
			return saved === undefined ? err(new AttemptNotEditable()) : ok(attemptView(saved));
		},
	);
}
