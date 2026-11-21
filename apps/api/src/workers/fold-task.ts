import { sql } from 'drizzle-orm';
import {
	asUser,
	lateFactExists,
	latestReadableSnapshotBefore,
	loadGoalFacts,
	upsertSnapshots,
	type GoalSnapshotRow,
} from '@tsundoku/db';
import { foldGoal, rulesKey } from '@tsundoku/engines';
import { GoalNotFound } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { GoalStateView } from '@tsundoku/contracts';
import type { FoldRun, FoldView, FoldTask, FoldTaskDeps } from '#src/infra/types.ts';

function withoutCarry(view: GoalStateView): FoldView {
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
 * steps back to the snapshot before that; then writes a snapshot for every day this fold closed,
 * which replaces any stale one for the same day. Cancelling `signal` cancels the running statement.
 */
export function foldForUser(
	deps: FoldTaskDeps,
	task: FoldTask,
	signal: AbortSignal,
): Promise<Result<FoldRun, GoalNotFound>> {
	const { userId, goalId, today } = task;
	const { rules, snapshotSteps } = deps;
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
			// A fact landing between the probe and the load is harmless: the load starts at the
			// resume instant, and a fact before it leaves the new snapshots' lastSeq below its seq,
			// so the next fold finds them stale and steps back.
			await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${goalId}::text))`);
			// A snapshot computed under other rules would mix their state with this fold's days, so
			// one is taken as absent (and the fold starts from scratch, as past the step limit).
			const key = rulesKey(rules);
			const underRules = (s: GoalSnapshotRow | undefined) =>
				s?.state.carry.rulesKey === key ? s : undefined;
			let snapshot = underRules(
				await latestReadableSnapshotBefore(tx, goalId, today, deps.onUnreadableSnapshot),
			);
			for (let step = 1; snapshot !== undefined; step++) {
				const stale = await lateFactExists(
					tx,
					userId,
					goalId,
					resumeInstant(snapshot),
					snapshot.lastSeq,
				);
				if (!stale) break;
				snapshot =
					step >= snapshotSteps
						? undefined
						: underRules(
								await latestReadableSnapshotBefore(
									tx,
									goalId,
									snapshot.date,
									deps.onUnreadableSnapshot,
								),
							);
			}
			await deps.afterStalenessProbe?.(tx);
			const facts = await loadGoalFacts(
				tx,
				userId,
				goalId,
				snapshot === undefined ? undefined : resumeInstant(snapshot),
			);
			if (snapshot === undefined && !facts.some((f) => f.type === 'goal.created')) {
				return err(new GoalNotFound());
			}
			const loaded = performance.now();

			const rows: GoalSnapshotRow[] = [];
			const state = foldGoal({
				facts,
				today,
				rules,
				...(snapshot && { snapshot: snapshot.state }),
				onDayClosed: (view) =>
					rows.push({
						goalId,
						userId,
						// A closed day always has its date.
						date: view.carry.lastClosedDate!,
						lastSeq: view.carry.lastSeq,
						state: view,
					}),
			});
			const folded = performance.now();
			await upsertSnapshots(tx, rows);
			const written = performance.now();

			return ok({
				// The view without its carry: the days and totals ride along so state and Today need
				// no second read, and the carry stays in the snapshots.
				summary: { ...withoutCarry(state), closedDays: rows.length },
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
