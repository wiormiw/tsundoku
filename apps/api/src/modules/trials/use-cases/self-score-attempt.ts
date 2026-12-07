import * as v from 'valibot';
import { asUser } from '@tsundoku/db';
import { Uuid, type Trial, type TrialAttemptView } from '@tsundoku/contracts';
import {
	AiGradingConflict,
	AttemptNotEditable,
	RubricMismatch,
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
import { isOverTime, rubricCriteria, scoreResult } from '#src/modules/trials/use-cases/score.ts';
import type { SelfScoreInput, TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';

const MS_PER_S = 1000;

/**
 * The user scores each criterion when AI can't: it is off, or grading this attempt failed. The
 * same pass rule applies, and the attempt says it was self-scored wherever it shows.
 */
export async function selfScoreAttempt(
	deps: TrialsModuleDeps,
	{ userId, attemptId, body }: SelfScoreInput,
	signal: AbortSignal,
): Promise<Result<TrialAttemptView, AppError>> {
	const done = await asUser(
		deps.database,
		{ userId, signal, operation: 'trials.self_score', logger: deps.logger },
		async (tx): Promise<Result<TrialAttemptView, AppError>> => {
			const row = v.is(Uuid, attemptId) ? await findAttempt(tx, userId, attemptId) : undefined;
			if (row === undefined) return err(new TrialNotFound());
			if (row.state !== 'drafting' && row.state !== 'grading_failed') {
				return err(new AttemptNotEditable());
			}
			const aiOn = deps.llm.enabled && (await aiAllowed(tx, userId));
			if (aiOn && row.state !== 'grading_failed') return err(new AiGradingConflict());
			if (row.explanation.trim() === '' || row.evidence == null) return err(new TrialIncomplete());

			const rubric = row.rubric as Trial;
			const wanted = rubricCriteria(rubric, true);
			const given = new Map(body.scores.map((s) => [s.criterion, s]));
			const exact =
				given.size === body.scores.length &&
				given.size === wanted.length &&
				wanted.every((c) => given.has(c));
			if (!exact) return err(new RubricMismatch());

			const submittedAt = row.submittedAt ?? new Date(deps.clock.now().epochMilliseconds);
			const overTime = isOverTime({ startedAt: row.startedAt, submittedAt, rubric });
			const criteria = wanted.map((c) => {
				const { score, reason } = given.get(c)!;
				return { criterion: c, score, reason };
			});
			const result = scoreResult(criteria, { passMark: deps.passMark, overTime, practise: [] });
			const saved = await updateAttempt(tx, userId, attemptId, [row.state], {
				state: result.passed ? 'passed' : 'not_yet',
				selfScored: true,
				result,
				submittedAt,
				timeTakenS: Math.round((submittedAt.getTime() - row.startedAt.getTime()) / MS_PER_S),
			});
			return saved === undefined ? err(new AttemptNotEditable()) : ok(attemptView(saved));
		},
	);
	if (done.ok) {
		const { goalId, id, state } = done.value;
		deps.publish(userId, { type: 'trial.updated', v: 1, data: { goalId, attemptId: id, state } });
	}
	return done;
}
