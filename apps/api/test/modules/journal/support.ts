import { sql } from 'drizzle-orm';
import { appendFacts, insertGoal, insertPlan, setGoalStatus, type Tx } from '@tsundoku/db';
import type { Curriculum, GoalStatus, PushedFact } from '@tsundoku/contracts';
import { silentLogger } from '@tsundoku/lib/log';
import type { JournalModuleDeps } from '#src/modules/journal/journal.types.ts';
import { withRollback } from '@tsundoku/db/testing';
import { defaults } from '../../support/env.ts';
import {
	appDatabaseUrl,
	isMigrated,
	isPostgresReachable,
	openDatabase,
	ownerDatabaseUrl,
} from '../../support/infra.ts';
import { schema } from '@tsundoku/db';

export const live = (await isPostgresReachable()) && (await isMigrated(ownerDatabaseUrl));

/** The API's own role, so row-level security applies as in production. */
export const database = openDatabase(appDatabaseUrl, 4);

export const journalDeps = (
	db: JournalModuleDeps['database'] = database,
	factsPushMax: number = defaults.FACTS_PUSH_MAX,
): JournalModuleDeps => ({
	database: db,
	logger: silentLogger(),
	factsPushMax,
	publish: () => {},
});

/** Runs `work` on a rolled-back transaction, with the deps a use case takes over it. */
export function inRollback(
	work: (deps: JournalModuleDeps, tx: Tx) => Promise<void>,
	factsPushMax?: number,
): Promise<void> {
	return withRollback(database.db, (tx) =>
		work(journalDeps({ db: tx, control: database.control }, factsPushMax), tx),
	);
}

export async function insertUser(tx: Tx): Promise<string> {
	const id = Bun.randomUUIDv7();
	await tx.insert(schema.user).values({ id, name: 'T', email: `${id}@example.test` });
	return id;
}

/** Row-level security reads this for the rest of the transaction. */
const actAs = (tx: Tx, userId: string) =>
	tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);

export interface SeededGoal {
	goalId: string;
	areaId: string;
	activityId: string;
}

/** A goal in Jakarta with one area and one activity, in `status`; a plan unless it is drafting. */
export async function seedGoal(
	tx: Tx,
	userId: string,
	status: GoalStatus = 'running',
): Promise<SeededGoal> {
	await actAs(tx, userId);
	const goalId = Bun.randomUUIDv7();
	const areaId = Bun.randomUUIDv7();
	const activityId = Bun.randomUUIDv7();
	await insertGoal(tx, {
		id: goalId,
		userId,
		title: 'G',
		status: 'drafting',
		rangeActiveDays: 30,
		startDate: '2026-11-01',
		timezone: 'Asia/Jakarta',
		offlineCapPerMonth: null,
		areas: [{ id: areaId, name: 'A', position: 0 }],
	});
	const curriculum: Curriculum = {
		areas: [
			{
				id: areaId,
				name: 'A',
				milestones: [
					{
						id: Bun.randomUUIDv7(),
						title: 'All',
						days: 30,
						activities: [
							{
								id: activityId,
								name: 'P',
								unit: 'minutes',
								floor: 10,
								stretch: 30,
								cadence: { kind: 'daily' },
							},
						],
					},
				],
			},
		],
	};
	if (status !== 'drafting') {
		await insertPlan(tx, {
			goalId,
			userId,
			version: 1,
			curriculum,
			approvedAt: '2026-11-01T00:00:00.000Z',
		});
		await setGoalStatus(tx, userId, goalId, status);
	}
	return { goalId, areaId, activityId };
}

export const device = () => ({
	id: Bun.randomUUIDv7(),
	platform: 'android' as const,
	name: 'Pixel',
});

export const logged = (goal: SeededGoal, over: Partial<PushedFact> = {}): PushedFact =>
	({
		id: Bun.randomUUIDv7(),
		goalId: goal.goalId,
		type: 'activity.logged',
		v: 1,
		occurredAt: '2026-11-21T10:00:00.000Z',
		data: { activityId: goal.activityId, amount: 20 },
		...over,
	}) as PushedFact;

export const marked = (
	goal: SeededGoal,
	type: 'day.marked_offline' | 'day.unmarked_offline',
	date: string,
	occurredAt: string,
): PushedFact => ({
	id: Bun.randomUUIDv7(),
	goalId: goal.goalId,
	type,
	v: 1,
	occurredAt,
	data: { date },
});

/** A fact of another user, so its id is taken. */
export async function takenId(tx: Tx): Promise<string> {
	const other = await insertUser(tx);
	await actAs(tx, other);
	const id = Bun.randomUUIDv7();
	const appended = await appendFacts(tx, other, [
		{
			id,
			goalId: null,
			type: 'settings.changed',
			v: 1,
			occurredAt: '2026-11-21T10:00:00.000Z',
			data: {},
		},
	]);
	if (!appended.ok) throw appended.error;
	return id;
}
