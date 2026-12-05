import { asUser, enqueueJobs, goalsOf } from '@tsundoku/db';
import type { DraftView } from '@tsundoku/contracts';
import {
	AiOff,
	GoalNotFound,
	GoalNotRunning,
	RateLimited,
	ValidationFailed,
	type AppError,
} from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { PlannerModuleDeps, RequestDraftInput } from '#src/modules/planner/planner.types.ts';
import {
	aiAllowed,
	findDraft,
	replaceDraft,
} from '#src/modules/planner/repository/planner.repository.ts';
import { draftView } from '#src/modules/planner/use-cases/draft-view.ts';

const DAY_S = 86_400;

/**
 * Asks for an AI draft of the goal's plan. One already being written is answered as it is, so a
 * double click or a second device never starts another.
 */
export async function requestDraft(
	deps: PlannerModuleDeps,
	input: RequestDraftInput,
	signal: AbortSignal,
): Promise<Result<DraftView, AppError>> {
	const { userId, goalId, body } = input;
	const options = { userId, signal, operation: 'planner.request_draft', logger: deps.logger };
	const now = new Date(deps.clock.now().epochMilliseconds);
	const checked = await asUser(
		deps.database,
		options,
		async (tx): Promise<Result<DraftView | undefined, AppError>> => {
			if (!deps.llm.enabled || !(await aiAllowed(tx, userId))) return err(new AiOff());
			const goal = (await goalsOf(tx, userId)).find((g) => g.id === goalId);
			if (goal === undefined) return err(new GoalNotFound());
			if (goal.status === 'ended') return err(new GoalNotRunning());
			if (goal.status === 'retrospective' && body.extraActiveDays === undefined) {
				return err(new ValidationFailed('Say how many active days to plan for.'));
			}
			const last = await findDraft(tx, userId, goalId);
			const writing =
				last?.state === 'requested' &&
				now.getTime() - last.requestedAt.getTime() < deps.draftTimeoutMs;
			return ok(writing ? draftView(last) : undefined);
		},
	);
	if (!checked.ok) return checked;
	if (checked.value !== undefined) return ok(checked.value);

	const budget = await deps.limit.consume(userId, { max: deps.dailyMax, window: DAY_S });
	if (!budget.allowed) {
		const details = { retryAfterS: budget.retryAfter };
		return err(new RateLimited('No AI drafts left for now.', { details }));
	}
	return asUser(deps.database, options, async (tx) => {
		const draftId = Bun.randomUUIDv7();
		const row = await replaceDraft(tx, {
			...body,
			goalId,
			userId,
			id: draftId,
			state: 'requested',
			requestedAt: now,
		});
		await enqueueJobs(tx, [
			{ key: `draft:${goalId}`, type: 'plan.draft', payload: { userId, goalId, draftId } },
		]);
		return ok(draftView(row));
	});
}
