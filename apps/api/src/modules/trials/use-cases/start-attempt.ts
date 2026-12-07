import * as v from 'valibot';
import { asUser } from '@tsundoku/db';
import { Uuid } from '@tsundoku/contracts';
import {
	MilestoneNotStarted,
	NoTrial,
	RateLimited,
	TrialNotFound,
	type AppError,
} from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import { insertAttempt, openAttempt } from '#src/modules/trials/repository/trials.repository.ts';
import { attemptView } from '#src/modules/trials/use-cases/attempt-view.ts';
import { goalTrials } from '#src/modules/trials/use-cases/goal-trials.ts';
import type {
	MilestoneLookup,
	StartedAttempt,
	TrialsModuleDeps,
} from '#src/modules/trials/trials.types.ts';

const DAY_S = 86_400;

/**
 * Starts the milestone's trial, copying the trial as its rubric and stamping the server's time; an
 * open attempt is resumed instead, so a double click or a second device never starts another.
 */
export async function startAttempt(
	deps: TrialsModuleDeps,
	input: MilestoneLookup,
	signal: AbortSignal,
): Promise<Result<StartedAttempt, AppError>> {
	const { userId, goalId, milestoneId } = input;
	const known = await goalTrials(deps, input, signal);
	if (!known.ok) return known;
	const placed = v.is(Uuid, milestoneId)
		? known.value.milestones.find((m) => m.milestone.id === milestoneId)
		: undefined;
	if (placed === undefined) return err(new TrialNotFound('No such milestone.'));
	const { trial } = placed.milestone;
	if (trial === undefined) return err(new NoTrial());
	if (placed.startDay > known.value.activeDaysUsed) return err(new MilestoneNotStarted());

	const options = { userId, signal, operation: 'trials.start', logger: deps.logger };
	const resume = () =>
		asUser(deps.database, options, async (tx) =>
			ok(await openAttempt(tx, userId, goalId, milestoneId)),
		);
	const open = (await resume()).value;
	if (open !== undefined) return ok({ attempt: attemptView(open), created: false });

	const budget = await deps.limit.consume(userId, { max: deps.dailyMax, window: DAY_S });
	if (!budget.allowed) {
		const details = { retryAfterS: budget.retryAfter };
		return err(new RateLimited('No trial attempts left for today.', { details }));
	}
	const inserted = await asUser(deps.database, options, async (tx) =>
		ok(
			await insertAttempt(tx, {
				id: Bun.randomUUIDv7(),
				userId,
				goalId,
				milestoneId,
				state: 'drafting',
				rubric: trial,
				startedAt: new Date(deps.clock.now().epochMilliseconds),
			}),
		),
	);
	if (inserted.value !== undefined)
		return ok({ attempt: attemptView(inserted.value), created: true });
	// Another request opened one between the look and the insert: that one is the attempt.
	const winner = (await resume()).value;
	return winner === undefined
		? err(new TrialNotFound())
		: ok({ attempt: attemptView(winner), created: false });
}
