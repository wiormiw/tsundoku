import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { Curriculum, type Activity, type GoalStatus, type GoalView } from '@tsundoku/contracts';
import { area, device, goal, plan } from './schema/goals.ts';
import { first, one } from './sql.ts';
import type { CurrentPlan, DeviceRow, GoalRow, NewDevice, NewGoal, NewPlan, Tx } from './types.ts';

// Goals that still hold their areas against the cap of three.
const OPEN: GoalStatus[] = ['drafting', 'running', 'retrospective'];

/** Stores a goal and its areas (one `area` row each, in the given order). */
export async function insertGoal(tx: Tx, input: NewGoal): Promise<GoalRow> {
	const { areas, ...columns } = input;
	const row = one(await tx.insert(goal).values(columns).returning(), 'goal');
	if (areas.length > 0) {
		await tx
			.insert(area)
			.values(areas.map((a) => ({ ...a, goalId: input.id, userId: input.userId })));
	}
	return row;
}

/** Moves a goal to `status`; undefined when the user has no such goal. */
export async function setGoalStatus(
	tx: Tx,
	userId: string,
	goalId: string,
	status: GoalStatus,
): Promise<GoalRow | undefined> {
	return first(
		await tx
			.update(goal)
			.set({ status })
			.where(and(eq(goal.id, goalId), eq(goal.userId, userId)))
			.returning(),
	);
}

/** Renames a goal; undefined when the user has no such goal. */
export async function setGoalTitle(
	tx: Tx,
	userId: string,
	goalId: string,
	title: string,
): Promise<GoalRow | undefined> {
	return first(
		await tx
			.update(goal)
			.set({ title })
			.where(and(eq(goal.id, goalId), eq(goal.userId, userId)))
			.returning(),
	);
}

/** Stores an approved plan version and points the goal at it. */
export async function insertPlan(tx: Tx, input: NewPlan): Promise<void> {
	await tx.insert(plan).values({ ...input, approvedAt: new Date(input.approvedAt) });
	await tx
		.update(goal)
		.set({ planVersion: input.version })
		.where(and(eq(goal.id, input.goalId), eq(goal.userId, input.userId)));
}

/** Areas held by the user's drafting, running and retrospective goals. */
export async function activeAreaCount(tx: Tx, userId: string): Promise<number> {
	const rows = await tx
		.select({ n: sql<number>`count(*)::int` })
		.from(area)
		.innerJoin(goal, eq(goal.id, area.goalId))
		.where(and(eq(area.userId, userId), eq(goal.userId, userId), inArray(goal.status, OPEN)));
	return one(rows, 'area count').n;
}

/**
 * Registers a device, or renames it and marks it seen when the id is known; undefined when the id
 * belongs to another user (row-level security hides that row from the conflict path).
 */
export async function upsertDevice(tx: Tx, input: NewDevice): Promise<DeviceRow | undefined> {
	return first(
		await tx
			.insert(device)
			.values(input)
			.onConflictDoUpdate({
				target: device.id,
				set: { platform: input.platform, name: input.name, lastSeenAt: sql`now()` },
				setWhere: eq(device.userId, input.userId),
			})
			.returning(),
	);
}

/** Marks a device seen now; false when the user has no such device. */
export async function touchDevice(tx: Tx, userId: string, deviceId: string): Promise<boolean> {
	const rows = await tx
		.update(device)
		.set({ lastSeenAt: sql`now()` })
		.where(and(eq(device.id, deviceId), eq(device.userId, userId)))
		.returning({ id: device.id });
	return rows.length > 0;
}

/** The user's goals, newest first. */
export async function goalsOf(tx: Tx, userId: string): Promise<GoalRow[]> {
	return tx
		.select()
		.from(goal)
		.where(eq(goal.userId, userId))
		.orderBy(desc(goal.createdAt), desc(goal.id));
}

/** The highest plan version of a goal with its curriculum validated; a stored one that no longer parses throws. */
export async function currentPlan(
	tx: Tx,
	userId: string,
	goalId: string,
): Promise<CurrentPlan | undefined> {
	const row = first(
		await tx
			.select()
			.from(plan)
			.where(and(eq(plan.userId, userId), eq(plan.goalId, goalId)))
			.orderBy(desc(plan.version))
			.limit(1),
	);
	if (row === undefined) return undefined;
	return {
		version: row.version,
		curriculum: v.parse(Curriculum, row.curriculum),
		approvedAt: row.approvedAt.toISOString(),
	};
}

/** Every activity any version of the goal's plan has had, the newest version's wording winning. */
export async function plannedActivities(
	tx: Tx,
	userId: string,
	goalId: string,
): Promise<Map<string, Activity>> {
	const rows = await tx
		.select({ curriculum: plan.curriculum })
		.from(plan)
		.where(and(eq(plan.userId, userId), eq(plan.goalId, goalId)))
		.orderBy(plan.version);
	return new Map(
		rows
			.flatMap((row) => v.parse(Curriculum, row.curriculum).areas)
			.flatMap((a) => a.milestones)
			.flatMap((m) => m.activities)
			.map((a) => [a.id, a]),
	);
}

/** Goals as clients see them, each with its areas in order. */
export async function goalViews(
	tx: Tx,
	userId: string,
	rows: readonly GoalRow[],
): Promise<GoalView[]> {
	if (rows.length === 0) return [];
	const areas = await tx
		.select({ id: area.id, goalId: area.goalId, name: area.name })
		.from(area)
		.where(
			and(
				eq(area.userId, userId),
				inArray(
					area.goalId,
					rows.map((r) => r.id),
				),
			),
		)
		.orderBy(area.position);
	return rows.map((row) => ({
		id: row.id,
		title: row.title,
		status: row.status,
		rangeActiveDays: row.rangeActiveDays,
		startDate: row.startDate,
		timezone: row.timezone,
		offlineCapPerMonth: row.offlineCapPerMonth,
		areas: areas.filter((a) => a.goalId === row.id).map(({ id, name }) => ({ id, name })),
		createdAt: row.createdAt.toISOString(),
	}));
}
