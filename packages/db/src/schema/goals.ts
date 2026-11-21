import { sql } from 'drizzle-orm';
import {
	check,
	date,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	text,
	unique,
	uuid,
} from 'drizzle-orm/pg-core';
import { GOAL_STATUSES, PLATFORMS } from '@tsundoku/contracts';
import { userRef } from './auth.ts';
import { at, createdAt } from './columns.ts';
import { ownerPolicy } from './rls.ts';

// A CHECK over a tuple, so the database refuses what the type already does.
const oneOf = (column: string, values: readonly string[]) =>
	sql.raw(`${column} in (${values.map((x) => `'${x}'`).join(', ')})`);

// Projections written alongside facts; the fact log stays the source of truth.

export const goal = pgTable.withRLS(
	'goal',
	{
		id: uuid('id').primaryKey(),
		userId: userRef().notNull(),
		title: text('title').notNull(),
		status: text('status', { enum: GOAL_STATUSES }).notNull(),
		rangeActiveDays: integer('range_active_days').notNull(),
		startDate: date('start_date', { mode: 'string' }).notNull(),
		timezone: text('timezone').notNull(),
		offlineCapPerMonth: integer('offline_cap_per_month'),
		planVersion: integer('plan_version'),
		createdAt: createdAt(),
	},
	(t) => [
		// The target of the composite foreign keys below: a child can only name its own user's goal.
		unique('goal_id_user_id_unique').on(t.id, t.userId),
		check('goal_status_check', oneOf('status', GOAL_STATUSES)),
		index('goal_user_idx').on(t.userId),
		ownerPolicy('goal'),
	],
);

export const area = pgTable.withRLS(
	'area',
	{
		id: uuid('id').primaryKey(),
		goalId: uuid('goal_id').notNull(),
		userId: userRef().notNull(),
		name: text('name').notNull(),
		position: integer('position').notNull(),
	},
	(t) => [
		foreignKey({
			name: 'area_goal_user_fk',
			columns: [t.goalId, t.userId],
			foreignColumns: [goal.id, goal.userId],
		}).onDelete('cascade'),
		index('area_goal_idx').on(t.goalId),
		index('area_user_idx').on(t.userId),
		ownerPolicy('area'),
	],
);

export const plan = pgTable.withRLS(
	'plan',
	{
		goalId: uuid('goal_id').notNull(),
		version: integer('version').notNull(),
		userId: userRef().notNull(),
		curriculum: jsonb('curriculum').notNull(),
		approvedAt: at('approved_at').notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.goalId, t.version] }),
		foreignKey({
			name: 'plan_goal_user_fk',
			columns: [t.goalId, t.userId],
			foreignColumns: [goal.id, goal.userId],
		}).onDelete('cascade'),
		ownerPolicy('plan'),
	],
);

export const device = pgTable.withRLS(
	'device',
	{
		id: uuid('id').primaryKey(),
		userId: userRef().notNull(),
		platform: text('platform', { enum: PLATFORMS }).notNull(),
		name: text('name').notNull(),
		lastSeenAt: at('last_seen_at').notNull().defaultNow(),
	},
	(t) => [
		check('device_platform_check', oneOf('platform', PLATFORMS)),
		index('device_user_idx').on(t.userId),
		ownerPolicy('device'),
	],
);
