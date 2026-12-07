import type { Followup, TrialAttemptView } from '@tsundoku/contracts';
import { AttemptNotEditable, type AppError } from '@tsundoku/lib/errors';
import { err, type Result } from '@tsundoku/lib/result';
import { updateAttempt } from '#src/modules/trials/repository/trials.repository.ts';
import { aiStep, moved } from '#src/modules/trials/use-cases/attempt-step.ts';
import type { AttemptLookup, TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';

/**
 * Tries the AI again on an attempt it gave up on, without the user redoing anything: grading when
 * the questions were answered, asking for them when they never came.
 */
export function regradeAttempt(
	deps: TrialsModuleDeps,
	lookup: AttemptLookup,
	signal: AbortSignal,
): Promise<Result<TrialAttemptView, AppError>> {
	return aiStep(deps, lookup, signal, 'trials.regrade', async (tx, row) => {
		if (row.state !== 'grading_failed') return err(new AttemptNotEditable());
		const asked = (row.followups as Followup[] | null) ?? [];
		const answered = asked.length > 0 && asked.every((f) => f.answer !== undefined);
		return moved(
			await updateAttempt(tx, lookup.userId, row.id, ['grading_failed'], {
				state: answered ? 'grading' : 'asking',
			}),
		);
	});
}
