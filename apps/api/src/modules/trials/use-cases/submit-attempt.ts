import type { TrialAttemptView } from '@tsundoku/contracts';
import { AttemptNotEditable, TrialIncomplete, type AppError } from '@tsundoku/lib/errors';
import { err, type Result } from '@tsundoku/lib/result';
import { updateAttempt } from '#src/modules/trials/repository/trials.repository.ts';
import { aiStep, moved } from '#src/modules/trials/use-cases/attempt-step.ts';
import type { AttemptLookup, TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';

const MS_PER_S = 1000;

/**
 * Hands the explanation and evidence in: the server's clock stops here for a timed trial, and the
 * AI is asked for follow-up questions.
 */
export function submitAttempt(
	deps: TrialsModuleDeps,
	lookup: AttemptLookup,
	signal: AbortSignal,
): Promise<Result<TrialAttemptView, AppError>> {
	return aiStep(deps, lookup, signal, 'trials.submit', async (tx, row) => {
		if (row.state !== 'drafting') return err(new AttemptNotEditable());
		if (row.explanation.trim() === '' || row.evidence == null) return err(new TrialIncomplete());
		const submittedAt = new Date(deps.clock.now().epochMilliseconds);
		const timeTakenS = Math.round((submittedAt.getTime() - row.startedAt.getTime()) / MS_PER_S);
		return moved(
			await updateAttempt(tx, lookup.userId, row.id, ['drafting'], {
				state: 'asking',
				submittedAt,
				timeTakenS,
			}),
		);
	});
}
