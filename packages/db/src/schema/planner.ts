import { foreignKey, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { DRAFT_ERRORS, DRAFT_STATES } from '@tsundoku/contracts';
import { userRef } from './auth.ts';
import { at } from './columns.ts';
import { goal } from './goals.ts';
import { ownerPolicy } from './rls.ts';

/** A goal's latest AI draft: one row, replaced by the next request. */
export const planDraft = pgTable.withRLS(
	'plan_draft',
	{
		goalId: uuid('goal_id').primaryKey(),
		userId: userRef().notNull(),
		/** New on every request, so the answer to an older one is not written over a newer. */
		id: uuid('id').notNull(),
		state: text('state', { enum: DRAFT_STATES }).notNull(),
		instructions: text('instructions'),
		videoUrl: text('video_url'),
		extraActiveDays: integer('extra_active_days'),
		proposal: jsonb('proposal'),
		error: text('error', { enum: DRAFT_ERRORS }),
		requestedAt: at('requested_at').notNull(),
	},
	(t) => [
		foreignKey({
			name: 'plan_draft_goal_user_fk',
			columns: [t.goalId, t.userId],
			foreignColumns: [goal.id, goal.userId],
		}).onDelete('cascade'),
		ownerPolicy('plan_draft'),
	],
);
