import { and, eq } from 'drizzle-orm';
import { planDraft, userSettings, type Tx } from '@tsundoku/db';

type DraftRow = typeof planDraft.$inferSelect;

/** Whether the user lets AI draft for them; the column default when they have no settings row. */
export async function aiAllowed(tx: Tx, userId: string): Promise<boolean> {
	const [row] = await tx
		.select({ llmEnabled: userSettings.llmEnabled })
		.from(userSettings)
		.where(eq(userSettings.userId, userId));
	return row?.llmEnabled ?? true;
}

export async function findDraft(
	tx: Tx,
	userId: string,
	goalId: string,
): Promise<DraftRow | undefined> {
	const [row] = await tx
		.select()
		.from(planDraft)
		.where(and(eq(planDraft.goalId, goalId), eq(planDraft.userId, userId)));
	return row;
}

/** Stores a new request in place of the goal's last one. */
export async function replaceDraft(
	tx: Tx,
	draft: typeof planDraft.$inferInsert,
): Promise<DraftRow> {
	const fresh = { proposal: null, error: null, instructions: null, videoUrl: null };
	const { goalId: _key, ...set } = { extraActiveDays: null, ...fresh, ...draft };
	const [row] = await tx
		.insert(planDraft)
		.values(draft)
		.onConflictDoUpdate({ target: planDraft.goalId, set })
		.returning();
	return row!;
}

/** Writes how a request ended; false when a newer one has taken its place. */
export async function finishDraft(
	tx: Tx,
	userId: string,
	draftId: string,
	outcome: Pick<DraftRow, 'state' | 'proposal' | 'error'>,
): Promise<boolean> {
	const rows = await tx
		.update(planDraft)
		.set(outcome)
		.where(and(eq(planDraft.id, draftId), eq(planDraft.userId, userId)))
		.returning({ id: planDraft.id });
	return rows.length > 0;
}
