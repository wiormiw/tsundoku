import { sql } from 'drizzle-orm';
import { index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { at, createdAt } from './columns.ts';

/**
 * Jobs waiting to run, written in the transaction that causes them. A row leaves when its job
 * finishes, so a lost queue only means it is sent again. The relay reads every user's rows, so
 * there is no `user_id` column (and no policy): the payload holds ids alone.
 */
export const outbox = pgTable(
	'outbox',
	{
		/** What the job is about: one row per key, so a burst of causes is one job. */
		key: text('key').primaryKey(),
		/** New on every enqueue: a job that was already running does not settle a newer one. */
		jobId: uuid('job_id').notNull().unique(),
		type: text('type').notNull(),
		payload: jsonb('payload').notNull(),
		traceparent: text('traceparent'),
		/** Not sent before this. Sending a row moves it on by a lease, after which it is sent again. */
		availableAt: at('available_at').notNull().defaultNow(),
		dispatches: integer('dispatches').notNull().default(0),
		/** Given up on: kept, with why, until someone replays or deletes it. */
		deadAt: at('dead_at'),
		error: text('error'),
		createdAt: createdAt(),
	},
	(t) => [
		index('outbox_available_at_idx')
			.on(t.availableAt)
			.where(sql`dead_at is null`),
	],
);
