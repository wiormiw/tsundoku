import {
	asUser,
	lateFactExists,
	latestSnapshotBefore,
	loadGoalFacts,
	upsertSnapshots,
	type GoalSnapshotRow,
} from '@tsundoku/db';
import { foldGoal, rulesKey } from '@tsundoku/engines';
import { GoalNotFound } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { FoldRun, FoldTask, FoldTaskDeps } from '#src/infra/types.ts';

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
			// The staleness probe and the load must see one snapshot of the log: at read committed a
			// late fact committing between them would reach foldGoal as a fact on a closed day.
			isolation: 'repeatable read',
			...(deps.onBackend && { onBackend: deps.onBackend }),
		},
		async (tx) => {
			const began = performance.now();
			// A snapshot computed under other rules would mix their state with this fold's days, so
			// one is taken as absent (and the fold starts from scratch, as past the step limit).
			const key = rulesKey(rules);
			const underRules = (s: GoalSnapshotRow | undefined) =>
				s?.state.carry.rulesKey === key ? s : undefined;
			let snapshot = underRules(await latestSnapshotBefore(tx, goalId, today));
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
						: underRules(await latestSnapshotBefore(tx, goalId, snapshot.date));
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
				summary: {
					phase: state.phase,
					endDate: state.endDate,
					today: state.today,
					required: state.required,
					lastSeq: state.lastSeq,
					closedDays: rows.length,
				},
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
