import { asUser, currentPlan } from '@tsundoku/db';
import type { TrialAttemptState } from '@tsundoku/contracts';
import { ok } from '@tsundoku/lib/result';
import type { CompleteOptions, LlmMessage } from '#src/infra/types.ts';
import {
	attemptsOf,
	findAttempt,
	updateAttempt,
} from '#src/modules/trials/repository/trials.repository.ts';
import type {
	AttemptAtWork,
	AttemptChange,
	AttemptLookup,
	AttemptRow,
	CheckedAnswer,
	TrialsModuleDeps,
} from '#src/modules/trials/trials.types.ts';
import type { Result } from '@tsundoku/lib/result';

const TRIES = 2;

/** The attempt if it is still in `state`; a job that finds it moved on has nothing to do. */
export async function attemptAtWork(
	deps: TrialsModuleDeps,
	{ userId, attemptId }: AttemptLookup,
	state: TrialAttemptState,
	signal: AbortSignal,
): Promise<AttemptAtWork | undefined> {
	const read = await asUser(
		deps.database,
		{ userId, signal, operation: 'trials.job_read', logger: deps.logger },
		async (tx) => {
			const row = await findAttempt(tx, userId, attemptId);
			if (row?.state !== state) return ok(undefined);
			const plan = await currentPlan(tx, userId, row.goalId);
			const milestone = plan?.curriculum.areas
				.flatMap((a) => a.milestones)
				.find((m) => m.id === row.milestoneId);
			const others = (await attemptsOf(tx, userId, row.goalId)).filter(
				(a) => a.milestoneId === row.milestoneId && a.id !== row.id,
			);
			const earlierQuestions = others.flatMap((a) =>
				((a.followups as { question: string }[] | null) ?? []).map((f) => f.question),
			);
			return ok({ row, title: milestone?.title ?? '', earlierQuestions });
		},
	);
	return read.value;
}

/**
 * Asks the model, checks the answer, and tells it once what was wrong. Undefined when no provider
 * answered or the second answer still fails its check.
 */
export async function askChecked<T>(
	deps: TrialsModuleDeps,
	messages: LlmMessage[],
	options: CompleteOptions,
	check: (content: string) => Result<T, string>,
	signal: AbortSignal,
): Promise<CheckedAnswer<T> | undefined> {
	for (let attempt = 0; attempt < TRIES; attempt++) {
		const answer = await deps.llm.complete(messages, signal, options);
		if (answer === undefined) return undefined;
		const checked = check(answer.content);
		if (checked.ok) return { value: checked.value, provider: answer.provider };
		messages.push(
			{ role: 'assistant', content: answer.content },
			{
				role: 'user',
				content: `That does not work:\n${checked.error}\nAnswer with the whole corrected JSON.`,
			},
		);
	}
	return undefined;
}

/** Moves an attempt on from `from` and tells the user's devices; nothing when it had moved already. */
export async function finishStep(
	deps: TrialsModuleDeps,
	row: AttemptRow,
	from: TrialAttemptState,
	set: AttemptChange,
	signal: AbortSignal,
): Promise<void> {
	const { userId, id: attemptId, goalId } = row;
	const saved = await asUser(
		deps.database,
		{ userId, signal, operation: 'trials.job_write', logger: deps.logger },
		async (tx) => ok(await updateAttempt(tx, userId, attemptId, [from], set)),
	);
	if (saved.value === undefined) return;
	deps.publish(userId, {
		type: 'trial.updated',
		v: 1,
		data: { goalId, attemptId, state: set.state },
	});
}
