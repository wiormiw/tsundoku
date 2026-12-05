import { asUser } from '@tsundoku/db';
import { Uuid, type DraftView } from '@tsundoku/contracts';
import { GoalNotFound, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import * as v from 'valibot';
import type { PlannerModuleDeps } from '#src/modules/planner/planner.types.ts';
import { findDraft } from '#src/modules/planner/repository/planner.repository.ts';
import { draftView } from '#src/modules/planner/use-cases/draft-view.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

/** The goal's latest draft; a goal that never had one answers as a goal that is not there. */
export function getDraft(
	deps: PlannerModuleDeps,
	{ userId, goalId }: GoalLookup,
	signal: AbortSignal,
): Promise<Result<DraftView, AppError>> {
	return asUser(
		deps.database,
		{ userId, signal, operation: 'planner.get_draft', logger: deps.logger },
		async (tx): Promise<Result<DraftView, AppError>> => {
			const row = v.is(Uuid, goalId) ? await findDraft(tx, userId, goalId) : undefined;
			return row ? ok(draftView(row)) : err(new GoalNotFound('No draft for this goal.'));
		},
	);
}
