import {
	bigint,
	date,
	index,
	jsonb,
	integer,
	pgTable,
	primaryKey,
	text,
	unique,
	uuid,
} from 'drizzle-orm/pg-core';
import { FACT_TYPES } from '@tsundoku/contracts';
import { userRef } from './auth.ts';
import { at } from './columns.ts';
import { ownerPolicy } from './rls.ts';

// seq is a bigint in Postgres and decimal text in TypeScript; `mode: 'bigint'` keeps it off JS numbers.
const seqColumn = (name: string) => bigint(name, { mode: 'bigint' });

/** The append-only fact log. `seq` is per user, handed out through `user_seq`. */
export const fact = pgTable.withRLS(
	'fact',
	{
		id: uuid('id').primaryKey(),
		userId: userRef().notNull(),
		goalId: uuid('goal_id'),
		seq: seqColumn('seq').notNull(),
		type: text('type', { enum: FACT_TYPES }).notNull(),
		v: integer('v').notNull(),
		occurredAt: at('occurred_at').notNull(),
		receivedAt: at('received_at').notNull().defaultNow(),
		data: jsonb('data').notNull(),
	},
	(t) => [
		unique('fact_user_id_seq_unique').on(t.userId, t.seq),
		index('fact_user_goal_occurred_idx').on(t.userId, t.goalId, t.occurredAt, t.seq),
		ownerPolicy('fact'),
	],
);

/** The last `seq` handed to a user; bumping it under its row lock keeps appends gapless. */
export const userSeq = pgTable.withRLS(
	'user_seq',
	{
		userId: userRef().primaryKey(),
		lastSeq: seqColumn('last_seq').notNull(),
	},
	() => [ownerPolicy('user_seq')],
);

/** The fold's state after the closed day `date`, so a later fold resumes instead of replaying. */
export const goalSnapshot = pgTable.withRLS(
	'goal_snapshot',
	{
		goalId: uuid('goal_id').notNull(),
		date: date('date', { mode: 'string' }).notNull(),
		userId: userRef().notNull(),
		lastSeq: seqColumn('last_seq').notNull(),
		state: jsonb('state').notNull(),
	},
	(t) => [primaryKey({ columns: [t.goalId, t.date] }), ownerPolicy('goal_snapshot')],
);
