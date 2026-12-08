import { setGoalTitle } from '@tsundoku/db';
import type { GoalDetailView } from '@tsundoku/contracts';
import type { AppError } from '@tsundoku/lib/errors';
import { ok, type Result } from '@tsundoku/lib/result';
import type { GoalsModuleDeps, RenameGoalInput } from '#src/modules/goals/goals.types.ts';
import { writeGoal } from '#src/modules/goals/use-cases/write-goal.ts';

/** Gives a goal a new title in any status: the row shows it, the log records when it changed. */
export async function renameGoal(
	deps: GoalsModuleDeps,
	input: RenameGoalInput,
	signal: AbortSignal,
): Promise<Result<GoalDetailView, AppError>> {
	const { userId, goalId, body } = input;
	return writeGoal(
		deps,
		input,
		'goals.rename',
		async (tx) => {
			await setGoalTitle(tx, userId, goalId, body.title);
			return ok([
				{
					id: Bun.randomUUIDv7(),
					goalId,
					type: 'goal.renamed',
					v: 1,
					occurredAt: deps.clock.now().toString({ smallestUnit: 'millisecond' }),
					data: { title: body.title },
				},
			]);
		},
		signal,
	);
}
