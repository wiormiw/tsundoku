import * as v from 'valibot';
import { asUser, currentPlan, enqueueJobs } from '@tsundoku/db';
import { Uuid, type HelpView } from '@tsundoku/contracts';
import { AiOff, RateLimited, TrialNotFound, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import { aiAllowed, countHelp } from '#src/modules/trials/repository/trials.repository.ts';
import type { HelpInput, HelpRecord, TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';

const DAY_S = 86_400;

/** Where a user's hint waits: their id in the key, so nobody else can read it. */
export const hintKey = (userId: string, requestId: string) => `${userId}:${requestId}`;

/**
 * Asks the AI for a hint on a stuck activity. The ask is noted on its milestone (shown with the
 * trial, never scored); the hint itself lives a day in Valkey, off the record.
 */
export async function requestHelp(
	deps: TrialsModuleDeps,
	{ userId, goalId, activityId, body }: HelpInput,
	signal: AbortSignal,
): Promise<Result<HelpView, AppError>> {
	const options = { userId, signal, operation: 'trials.help', logger: deps.logger };
	const found = await asUser(deps.database, options, async (tx) => {
		const allowed = deps.llm.enabled && (await aiAllowed(tx, userId));
		const plan =
			v.is(Uuid, goalId) && v.is(Uuid, activityId)
				? await currentPlan(tx, userId, goalId)
				: undefined;
		const milestone = plan?.curriculum.areas
			.flatMap((a) => a.milestones)
			.find((m) => m.activities.some((a) => a.id === activityId));
		const activity = milestone?.activities.find((a) => a.id === activityId);
		return ok({ allowed, milestone, activity });
	});
	const { allowed, milestone, activity } = found.value;
	if (!allowed) return err(new AiOff('AI help is off.'));
	if (milestone === undefined || activity === undefined) {
		return err(new TrialNotFound('No such activity.'));
	}

	const budget = await deps.helpLimit.consume(userId, { max: deps.helpDailyMax, window: DAY_S });
	if (!budget.allowed) {
		const details = { retryAfterS: budget.retryAfter };
		return err(new RateLimited('No hints left for today.', { details }));
	}
	const requestId = Bun.randomUUIDv7();
	const record: HelpRecord = {
		rung: body.rung,
		blocker: body.blocker,
		activity: activity.name,
		...(activity.deliverable === undefined ? {} : { deliverable: activity.deliverable }),
		milestone: milestone.title,
		state: 'pending',
	};
	// Kept first, so the job never runs without it.
	await deps.hints.put(hintKey(userId, requestId), JSON.stringify(record), deps.helpTtlS, signal);
	await asUser(deps.database, options, async (tx) => {
		await countHelp(tx, userId, goalId, milestone.id);
		await enqueueJobs(tx, [
			{ key: `help.hint:${requestId}`, type: 'help.hint', payload: { userId, requestId } },
		]);
		return ok(undefined);
	});
	return ok({ requestId, state: 'pending' });
}
