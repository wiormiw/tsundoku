import { sql } from 'drizzle-orm';
import {
	boolean,
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	text,
	uniqueIndex,
	uuid,
} from 'drizzle-orm/pg-core';
import { OPEN_ATTEMPT_STATES, TRIAL_ATTEMPT_STATES } from '@tsundoku/contracts';
import { userRef } from './auth.ts';
import { at } from './columns.ts';
import { goal } from './goals.ts';
import { ownerPolicy } from './rls.ts';

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/**
 * One try at a milestone's trial. Not a fact: it changes no fold. `rubric` is the trial as it was
 * when the attempt started, so a later revision never moves its bar.
 */
export const trialAttempt = pgTable.withRLS(
	'trial_attempt',
	{
		id: uuid('id').primaryKey(),
		userId: userRef().notNull(),
		goalId: uuid('goal_id').notNull(),
		milestoneId: uuid('milestone_id').notNull(),
		state: text('state', { enum: TRIAL_ATTEMPT_STATES }).notNull(),
		rubric: jsonb('rubric').notNull(),
		explanation: text('explanation').notNull().default(''),
		evidence: jsonb('evidence'),
		/** `{ question, answer? }[]`. */
		followups: jsonb('followups'),
		result: jsonb('result'),
		selfScored: boolean('self_scored').notNull().default(false),
		provider: text('provider'),
		/** The server's clock: a time limit is measured from here to `submitted_at`. */
		startedAt: at('started_at').notNull(),
		submittedAt: at('submitted_at'),
		timeTakenS: integer('time_taken_s'),
	},
	(t) => [
		foreignKey({
			name: 'trial_attempt_goal_user_fk',
			columns: [t.goalId, t.userId],
			foreignColumns: [goal.id, goal.userId],
		}).onDelete('cascade'),
		check('trial_attempt_state_check', sql`state in (${inList(TRIAL_ATTEMPT_STATES)})`),
		// One open attempt per milestone: a second start resumes it, and a race loses here.
		uniqueIndex('trial_attempt_open_uq')
			.on(t.goalId, t.milestoneId)
			.where(sql`state in (${inList(OPEN_ATTEMPT_STATES)})`),
		index('trial_attempt_user_started_idx').on(t.userId, t.startedAt),
		ownerPolicy('trial_attempt'),
	],
);

/** How often help was asked for on a milestone; shown with its trial, never scored. */
export const milestoneHelp = pgTable.withRLS(
	'milestone_help',
	{
		goalId: uuid('goal_id').notNull(),
		milestoneId: uuid('milestone_id').notNull(),
		userId: userRef().notNull(),
		count: integer('count').notNull().default(0),
	},
	(t) => [
		primaryKey({ columns: [t.goalId, t.milestoneId] }),
		foreignKey({
			name: 'milestone_help_goal_user_fk',
			columns: [t.goalId, t.userId],
			foreignColumns: [goal.id, goal.userId],
		}).onDelete('cascade'),
		ownerPolicy('milestone_help'),
	],
);
