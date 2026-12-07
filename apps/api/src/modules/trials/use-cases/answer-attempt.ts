import type { Followup, TrialAttemptView } from '@tsundoku/contracts';
import { AttemptNotEditable, TrialIncomplete, type AppError } from '@tsundoku/lib/errors';
import { err, type Result } from '@tsundoku/lib/result';
import { updateAttempt } from '#src/modules/trials/repository/trials.repository.ts';
import { aiStep, moved } from '#src/modules/trials/use-cases/attempt-step.ts';
import type { AnswerInput, TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';

/** One answer per follow-up question, in order; then the AI grades. The answers are not timed. */
export function answerAttempt(
	deps: TrialsModuleDeps,
	{ body, ...lookup }: AnswerInput,
	signal: AbortSignal,
): Promise<Result<TrialAttemptView, AppError>> {
	return aiStep(deps, lookup, signal, 'trials.answer', async (tx, row) => {
		if (row.state !== 'answering') return err(new AttemptNotEditable());
		const asked = (row.followups as Followup[] | null) ?? [];
		if (body.answers.length !== asked.length) return err(new TrialIncomplete());
		const followups = asked.map((f, i) => ({ question: f.question, answer: body.answers[i]! }));
		return moved(
			await updateAttempt(tx, lookup.userId, row.id, ['answering'], {
				state: 'grading',
				followups,
			}),
		);
	});
}
