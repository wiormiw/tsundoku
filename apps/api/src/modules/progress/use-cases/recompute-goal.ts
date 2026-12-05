import { asUser, enqueueJobs } from '@tsundoku/db';
import type { AppError } from '@tsundoku/lib/errors';
import { ok, type Result } from '@tsundoku/lib/result';
import type { RecomputeDeps } from '#src/modules/progress/progress.types.ts';
import { openTimezone, syncStatus } from '#src/modules/progress/repository/progress.repository.ts';
import { loadState } from '#src/modules/progress/use-cases/load-state.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

/**
 * Folds a goal as of its local today, so the next read finds it cached, moves its row into and out
 * of retrospective as the fold says, and tells the user's devices. It also books itself for the goal's next midnight, when the day closes and the
 * state changes with no new fact; that run books the one after. A goal that is drafting,
 * ended or gone ends the chain.
 */
export async function recomputeGoal(
	deps: RecomputeDeps,
	input: GoalLookup,
	signal: AbortSignal,
): Promise<Result<void, AppError>> {
	const { userId, goalId } = input;
	const options = { userId, signal, operation: 'progress.recompute', logger: deps.logger };
	const now = deps.clock.now();
	const today = await asUser(deps.database, options, async (tx) => {
		const timezone = await openTimezone(tx, userId, goalId);
		if (timezone === undefined) return ok(undefined);
		const date = now.toZonedDateTimeISO(timezone).toPlainDate();
		// By goal, so it is the same every night and users do not all fold at 00:00.
		const spreadS = Number(Bun.hash(goalId) % BigInt(deps.daySpreadS + 1));
		const midnight = date.add({ days: 1 }).toZonedDateTime(timezone);
		await enqueueJobs(tx, [
			{
				key: `day-close:${goalId}`,
				type: 'progress.recompute',
				payload: { userId, goalId },
				availableAt: new Date(midnight.add({ seconds: spreadS }).epochMilliseconds),
			},
		]);
		// Someone with a goal whose days count gets reminders; the job books itself from there.
		await enqueueJobs(
			tx,
			[{ key: `reminder:${userId}`, type: 'reminder.send', payload: { userId } }],
			true,
		);
		return ok(date.toString());
	});
	if (today.value === undefined) return ok(undefined);

	const state = await loadState(deps, { userId, goalId, today: today.value }, signal);
	if (!state.ok) return state;
	const { lastSeq, phase } = state.value;
	await asUser(deps.database, options, async (tx) =>
		ok(await syncStatus(tx, userId, goalId, phase)),
	);
	deps.publish(userId, { type: 'state.updated', v: 1, data: { goalId, lastSeq } });
	return ok(undefined);
}
