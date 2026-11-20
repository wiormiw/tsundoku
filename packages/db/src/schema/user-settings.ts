import { boolean, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { user } from './auth.ts';
import { ownerPolicy } from './rls.ts';

export const userSettings = pgTable(
	'user_settings',
	{
		userId: uuid('user_id')
			.primaryKey()
			.references(() => user.id, { onDelete: 'cascade' }),
		timezone: text('timezone').notNull().default('Asia/Jakarta'),
		emailReminders: boolean('email_reminders').notNull().default(true),
		llmEnabled: boolean('llm_enabled').notNull().default(true),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
	},
	() => [ownerPolicy('user_settings')],
).enableRLS();
