import { sql } from 'drizzle-orm';
import { schema } from '@tsundoku/db';
import type { Curriculum, GoalView } from '@tsundoku/contracts';
import { fixedClock } from '@tsundoku/lib/time';
import { silentLogger } from '@tsundoku/lib/log';
import { GoalNotFound } from '@tsundoku/lib/errors';
import { err } from '@tsundoku/lib/result';
import { engine } from '../../support/engine.ts';
import { defaults } from '../../support/env.ts';
import type { GoalsModuleDeps } from '#src/modules/goals/goals.types.ts';
import { withRollback } from '@tsundoku/db/testing';
import type { Tx } from '@tsundoku/db';
import {
	appDatabaseUrl,
	isMigrated,
	isPostgresReachable,
	openDatabase,
	ownerDatabaseUrl,
} from '../../support/infra.ts';

export const live = (await isPostgresReachable()) && (await isMigrated(ownerDatabaseUrl));

/** The API's own role, so row-level security applies as in production. */
export const database = openDatabase(appDatabaseUrl, 4);

/** A user row, which better-auth owns and the app role may write; no settings row. */
export async function insertUser(tx: Tx): Promise<string> {
	const id = Bun.randomUUIDv7();
	await tx.insert(schema.user).values({ id, name: 'T', email: `${id}@example.test` });
	return id;
}

/** Runs `work` on a rolled-back transaction, with the deps a use case takes over it. */
export function inRollback(work: (deps: GoalsModuleDeps, tx: Tx) => Promise<void>): Promise<void> {
	return withRollback(database.db, (tx) =>
		work(goalsDeps({ db: tx, control: database.control }), tx),
	);
}

/** 2026-11-21 10:00 UTC: the local date is the 21st in Jakarta (the default) and the 22nd in Kiritimati. */
export const NOW = '2026-11-21T10:00:00Z';

export const goalsDeps = (db: GoalsModuleDeps['database'] = database): GoalsModuleDeps => ({
	database: db,
	logger: silentLogger(),
	clock: fixedClock(NOW),
	engine,
	loadState: async () => err(new GoalNotFound()),
	revisionMaxRatio: defaults.PLAN_REVISION_MAX_RATIO,
	publish: () => {},
});

export const createBody = (areas: number, over: Record<string, unknown> = {}) => ({
	title: 'Be good at things',
	areas: Array.from({ length: areas }, (_, i) => ({ name: `Area ${i + 1}` })),
	rangeActiveDays: 30,
	startDate: '2026-11-21',
	...over,
});

/** A curriculum that covers every area of `goal` for its whole range. */
export const curriculumFor = (goal: GoalView): Curriculum => ({
	areas: goal.areas.map((a) => ({
		id: a.id,
		name: a.name,
		milestones: [
			{
				id: Bun.randomUUIDv7(),
				title: 'All of it',
				days: goal.rangeActiveDays,
				activities: [
					{
						id: Bun.randomUUIDv7(),
						name: 'Practise',
						unit: 'minutes',
						floor: 10,
						stretch: 30,
						cadence: { kind: 'daily' },
					},
				],
			},
		],
	})),
});

/** Gives the user a settings row in `timezone` (the table's policy needs the user's id set). */
export async function setTimezone(tx: Tx, userId: string, timezone: string): Promise<void> {
	await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
	await tx.insert(schema.userSettings).values({ userId, timezone });
}
