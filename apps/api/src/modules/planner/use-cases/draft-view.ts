import type { DraftView } from '@tsundoku/contracts';
import type { findDraft } from '#src/modules/planner/repository/planner.repository.ts';

/** A stored draft as clients see it; the proposal was validated when it was written. */
export const draftView = (row: NonNullable<Awaited<ReturnType<typeof findDraft>>>): DraftView => ({
	id: row.id,
	state: row.state,
	proposal: row.proposal as DraftView['proposal'],
	error: row.error,
	requestedAt: row.requestedAt.toISOString(),
});
