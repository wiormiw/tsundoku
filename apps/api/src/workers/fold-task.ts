import { sql } from 'drizzle-orm';
import {
	asUser,
	lateFactExists,
	latestReadableSnapshotBefore,
	loadGoalFacts,
	upsertSnapshots,
	type GoalSnapshotRow,
} from '@tsundoku/db';
import { GoalNotFound } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { GoalStateView, StateView } from '@tsundoku/contracts';
import type { FoldRun, FoldTask, FoldTaskDeps } from '#src/infra/types.ts';

function withoutCarry(view: GoalStateView): StateView {
	const { carry: _carry, ...rest } = view;
	return rest;
}

/** The start of the local day after a snapshot's: where the facts it has not seen begin. */
function resumeInstant(snapshot: GoalSnapshotRow): string {
	return Temporal.PlainDate.from(snapshot.date)
		.add({ days: 1 })
		.toZonedDateTime(snapshot.state.carry.timezone)
		.toInstant()
		.toString();
}

/**
 * Folds one goal for one user, inside `asUser` so row-level security decides what is readable: a
 * goal that is not the user's reads as no goal. Resumes from the latest snapshot before `today`
 * unless a fact on a day it covers arrived after it (fold-semantics, Ruling B), in which case it
 * steps back to the snapshot before that; then writes a snapshot for each of the newest
 * `snapshotSteps` days this fold closed (a step back never reaches an older one), each replacing
 * any stale one for the same day. Cancelling `signal` cancels the running statement.
 */
export function foldForUser(
	deps: FoldTaskDeps,
	task: FoldTask,
	signal: AbortSignal,
): Promise<Result<FoldRun, GoalNotFound>> {
	const { userId, goalId, today } = task;
	const { rules, rulesKey, snapshotSteps } = deps;
	return asUser(
		deps.target,
		{
			userId,
			signal,
			operation: 'fold',
			...(deps.onBackend && { onBackend: deps.onBackend }),
		},
		async (tx) => {
			const began = performance.now();
			// One fold of a goal at a time, taken before anything is read. Read committed, not
			// repeatable read: that snapshot is taken at asUser's first statement, before this lock
			// is won, so a waiting fold would not see the first one's snapshots and its upsert
			// would fail with 40001. At read committed each statement sees what the holder committed.
			// Facts can still commit between the probe and the load. Appends of one user serialise on
			// user_seq, so seq order is commit order: if the load saw a newer fact, every earlier one
			// is committed too, and probing again after the load finds a late fact among them. A
			// snapshot that fails that second probe is stepped back from and the facts reloaded.
			await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${goalId}::text))`);
			// A snapshot computed under other rules would mix their state with this fold's days, so
			// one is taken as absent (and the fold starts from scratch, as past the step limit).
			const underRules = (s: GoalSnapshotRow | undefined) =>
				s?.state.carry.rulesKey === rulesKey ? s : undefined;
			const older = async (before: string) =>
				underRules(
					await latestReadableSnapshotBefore(tx, goalId, before, deps.onUnreadableSnapshot),
				);
			const stale = (snap: GoalSnapshotRow) =>
				lateFactExists(tx, userId, goalId, resumeInstant(snap), snap.lastSeq);
			let snapshot = await older(today);
			let step = 1;
			// Steps back past stale snapshots, then from scratch once `snapshotSteps` are spent.
			const stepBack = async (from: GoalSnapshotRow) =>
				step++ >= snapshotSteps ? undefined : await older(from.date);
			let facts: Awaited<ReturnType<typeof loadGoalFacts>>;
			for (;;) {
				while (snapshot !== undefined && (await stale(snapshot)))
					snapshot = await stepBack(snapshot);
				await deps.afterStalenessProbe?.(tx);
				facts = await loadGoalFacts(
					tx,
					userId,
					goalId,
					snapshot === undefined ? undefined : resumeInstant(snapshot),
				);
				// From scratch reads the whole log in one statement: nothing to re-probe.
				if (snapshot === undefined || !(await stale(snapshot))) break;
				snapshot = await stepBack(snapshot);
			}
			if (snapshot === undefined && !facts.some((f) => f.type === 'goal.created')) {
				return err(new GoalNotFound());
			}
			const loaded = performance.now();

			// The .NET engine, in this thread: synchronous, which is why folds run in workers.
			const { state, closed, closedDays } = deps.engine.fold({
				facts,
				today,
				rules,
				keepClosed: snapshotSteps,
				...(snapshot && { snapshot: snapshot.state }),
			});
			const rows: GoalSnapshotRow[] = closed.map((view) => ({
				goalId,
				userId,
				// A closed day always has its date.
				date: view.carry.lastClosedDate!,
				lastSeq: view.carry.lastSeq,
				state: view,
			}));
			const folded = performance.now();
			await upsertSnapshots(tx, rows);
			const written = performance.now();

			return ok({
				// The view without its carry: the days and totals ride along so state and Today need
				// no second read, and the carry stays in the snapshots.
				summary: { ...withoutCarry(state), closedDays },
				factCount: facts.length,
				timings: {
					loadMs: loaded - began,
					foldMs: folded - loaded,
					writeMs: written - folded,
				},
			});
		},
	);
}
