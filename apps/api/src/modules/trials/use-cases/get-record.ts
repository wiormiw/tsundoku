import { asUser } from '@tsundoku/db';
import type { TrialRecordView } from '@tsundoku/contracts';
import type { AppError } from '@tsundoku/lib/errors';
import { ok, type Result } from '@tsundoku/lib/result';
import { attemptsOf, helpCounts } from '#src/modules/trials/repository/trials.repository.ts';
import { attemptView } from '#src/modules/trials/use-cases/attempt-view.ts';
import { goalTrials } from '#src/modules/trials/use-cases/goal-trials.ts';
import type { TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

/** Every milestone of the plan in force, with its trial, its attempts and how often help was asked. */
export async function getRecord(
	deps: TrialsModuleDeps,
	lookup: GoalLookup,
	signal: AbortSignal,
): Promise<Result<TrialRecordView, AppError>> {
	const known = await goalTrials(deps, lookup, signal);
	if (!known.ok) return known;
	const { milestones, activeDaysUsed, aiGrading } = known.value;
	const { userId, goalId } = lookup;
	const read = await asUser(
		deps.database,
		{ userId, signal, operation: 'trials.record', logger: deps.logger },
		async (tx) =>
			ok({
				attempts: await attemptsOf(tx, userId, goalId),
				help: await helpCounts(tx, userId, goalId),
			}),
	);
	const { attempts, help } = read.value;
	return ok({
		aiGrading,
		providers: [...deps.providers],
		milestones: milestones.map(({ milestone, startDay }) => ({
			milestoneId: milestone.id,
			title: milestone.title,
			...(milestone.trial === undefined ? {} : { trial: milestone.trial }),
			helpCount: help.get(milestone.id) ?? 0,
			started: startDay <= activeDaysUsed,
			attempts: attempts.filter((a) => a.milestoneId === milestone.id).map(attemptView),
		})),
	});
}
