import type { Followup, Trial, TrialEvidence } from '@tsundoku/contracts';
import type { AppError } from '@tsundoku/lib/errors';
import { ok, type Result } from '@tsundoku/lib/result';
import {
	askChecked,
	attemptAtWork,
	finishStep,
} from '#src/modules/trials/use-cases/attempt-job.ts';
import { isOverTime, rubricCriteria, scoreResult } from '#src/modules/trials/use-cases/score.ts';
import { gradeMessages, readGrade, userWords } from '#src/modules/trials/use-cases/trial-prompt.ts';
import type { AttemptLookup, TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';

// Grades must be comparable over time: the same attempt, the same score.
const GRADE_TEMPERATURE = 0;

/**
 * The job after the answers: the AI scores every criterion, quoting the user, and the server
 * decides the pass. A grade it cannot accept, from every provider, leaves `grading_failed`.
 */
export async function gradeAttempt(
	deps: TrialsModuleDeps,
	input: AttemptLookup,
	signal: AbortSignal,
): Promise<Result<void, AppError>> {
	const work = await attemptAtWork(deps, input, 'grading', signal);
	if (work === undefined) return ok(undefined);
	const { row, title } = work;
	const rubric = row.rubric as Trial;
	const evidence = row.evidence as TrialEvidence;
	const followups = (row.followups as Followup[] | null) ?? [];
	const criteria = rubricCriteria(rubric, false);
	const words = userWords(
		row.explanation,
		evidence,
		followups.map((f) => f.answer ?? ''),
	);
	const messages = gradeMessages({
		title,
		rubric,
		explanation: row.explanation,
		evidence,
		followups,
		criteria,
	});
	const answer = await askChecked(
		deps,
		messages,
		{ temperature: GRADE_TEMPERATURE },
		(content) => readGrade(content, criteria, words),
		signal,
	);
	if (answer === undefined) {
		await finishStep(deps, row, 'grading', { state: 'grading_failed' }, signal);
		return ok(undefined);
	}
	const overTime = isOverTime(rubric, row.startedAt, row.submittedAt ?? row.startedAt);
	const result = scoreResult(answer.value.criteria, {
		passMark: deps.passMark,
		overTime,
		practise: answer.value.practise,
	});
	await finishStep(
		deps,
		row,
		'grading',
		{ state: result.passed ? 'passed' : 'not_yet', result, provider: answer.provider },
		signal,
	);
	return ok(undefined);
}
