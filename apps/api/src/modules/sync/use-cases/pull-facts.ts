import { asUser, currentPlan, factsAfter, goalViews, goalsOf } from '@tsundoku/db';
import type { GoalDetailView, GoalState, SyncPullView } from '@tsundoku/contracts';
import { localDate } from '#src/engine/index.ts';
import type { AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { PullInput, SyncModuleDeps } from '#src/modules/sync/sync.types.ts';

/** Goals whose state a client shows: the others are drafts or finished. */
const HAS_STATE: readonly GoalDetailView['status'][] = ['running', 'retrospective'];

/** What the transaction reads: `goals` only on the last page. */
type Page = Omit<SyncPullView, 'states'>;

/**
 * One keyset page of the user's facts after `since`. One row more than the page is read to know
 * whether another follows. The last page also carries the goals with their current plans and the
 * state of each running or retrospective goal (through the cache, as the state route does), so a
 * client that has caught up holds everything. The facts and goals are read in one transaction, not one snapshot (read committed: a
 * fact may land between the two reads); the states
 * come after and may already include facts past `nextSince`, which the next pull delivers.
 */
export async function pullFacts(
	deps: SyncModuleDeps,
	input: PullInput,
	signal: AbortSignal,
): Promise<Result<SyncPullView, AppError>> {
	const { userId, since } = input;
	const limit = Math.min(input.limit ?? deps.pullPageMax, deps.pullPageMax);
	const page = await asUser(
		deps.database,
		{ userId, signal, operation: 'sync.pull', logger: deps.logger },
		async (tx): Promise<Result<Page, never>> => {
			const read = await factsAfter(tx, userId, since, limit + 1);
			const hasMore = read.length > limit;
			const facts = hasMore ? read.slice(0, limit) : read;
			const nextSince = facts.at(-1)?.seq ?? since;
			if (hasMore) return ok({ facts, nextSince, hasMore });
			const rows = await goalsOf(tx, userId);
			const views = await goalViews(tx, userId, rows);
			const goals: GoalDetailView[] = [];
			for (const view of views) {
				goals.push({ ...view, plan: (await currentPlan(tx, userId, view.id)) ?? null });
			}
			return ok({ facts, nextSince, hasMore, goals });
		},
	);
	const { goals, ...rest } = page.value;
	if (goals === undefined) return ok(rest);

	const folded = await Promise.all(
		goals
			.filter((g) => HAS_STATE.includes(g.status))
			.map(async (g): Promise<Result<GoalState, AppError>> => {
				const today = localDate(deps.clock.now().toString(), g.timezone).toString();
				const state = await deps.loadState({ userId, goalId: g.id, today }, signal);
				return state.ok ? ok({ goalId: g.id, state: state.value }) : state;
			}),
	);
	const states: GoalState[] = [];
	for (const f of folded) {
		if (!f.ok) return err(f.error);
		states.push(f.value);
	}
	return ok({ ...rest, goals, states });
}
