import { asUser } from '@tsundoku/db';
import type { StateView } from '@tsundoku/contracts';
import { GoalNotFound, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import { stateCacheKey } from '#src/infra/state-cache.ts';
import type { StateInput, ProgressModuleDeps } from '#src/modules/progress/progress.types.ts';
import { goalLastSeq } from '#src/modules/progress/repository/progress.repository.ts';

/**
 * A goal's state as of `today`: the cache first, under a key that holds the goal's last fact seq
 * (a new fact is a new key), then, on a miss, one fold shared by every request that missed on the
 * same key (a herd of cold requests costs one pool task), whose answer is cached. A goal of
 * another user has no facts here, so it is not found. A cache that is down only costs the fold.
 */
export async function loadState(
	deps: ProgressModuleDeps,
	input: StateInput,
	signal: AbortSignal,
): Promise<Result<StateView, AppError>> {
	const { userId, goalId, today } = input;
	const lastSeq = await asUser(
		deps.database,
		{ userId, signal, operation: 'progress.last_seq', logger: deps.logger },
		async (tx) => ok(await goalLastSeq(tx, userId, goalId)),
	);
	if (lastSeq.value === undefined) return err(new GoalNotFound());

	const key = stateCacheKey({ userId, goalId, lastSeq: lastSeq.value, today });
	const cached = await deps.cache.get(key, signal);
	if (cached !== undefined) return ok(cached);

	return deps.flights.run(
		key,
		async (workSignal): Promise<Result<StateView, AppError>> => {
			// A straggler that missed before the first fold's set lands here after it: look again.
			const filled = await deps.cache.get(key, workSignal);
			if (filled !== undefined) return ok(filled);
			const folded = await deps.pool.run({ userId, goalId, today }, workSignal);
			if (!folded.ok) return folded;
			// How many days the fold closed is its own business, not the state's.
			const { closedDays: _closed, ...view } = folded.value;
			await deps.cache.set(key, view, workSignal);
			return ok(view);
		},
		signal,
	);
}
