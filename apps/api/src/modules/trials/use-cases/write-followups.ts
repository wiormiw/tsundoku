import type { Trial, TrialEvidence } from '@tsundoku/contracts';
import type { AppError } from '@tsundoku/lib/errors';
import { ok, type Result } from '@tsundoku/lib/result';
import {
	askChecked,
	attemptAtWork,
	finishStep,
} from '#src/modules/trials/use-cases/attempt-job.ts';
import { followupMessages, readFollowups } from '#src/modules/trials/use-cases/trial-prompt.ts';
import type { AttemptLookup, TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';

// A little variety, so a retake hears new questions; grading itself runs at 0.
const FOLLOWUP_TEMPERATURE = 0.3;

/**
 * The job after a submit: the AI asks its follow-up questions, never the ones earlier attempts
 * heard. When no provider can, the attempt waits as `grading_failed` for a regrade or self-score.
 */
export async function writeFollowups(
	deps: TrialsModuleDeps,
	input: AttemptLookup,
	signal: AbortSignal,
): Promise<Result<void, AppError>> {
	const work = await attemptAtWork(deps, input, 'asking', signal);
	if (work === undefined) return ok(undefined);
	const { row, title, earlierQuestions } = work;
	const messages = followupMessages({
		title,
		rubric: row.rubric as Trial,
		explanation: row.explanation,
		evidence: row.evidence as TrialEvidence,
		count: deps.followups,
		earlierQuestions,
	});
	const answer = await askChecked(
		deps,
		messages,
		{ temperature: FOLLOWUP_TEMPERATURE },
		(content) => readFollowups(content, deps.followups),
		signal,
	);
	await finishStep(
		deps,
		row,
		'asking',
		answer === undefined
			? { state: 'grading_failed' }
			: { state: 'answering', followups: answer.value.map((question) => ({ question })) },
		signal,
	);
	return ok(undefined);
}
