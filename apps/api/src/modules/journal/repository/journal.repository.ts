import { and, eq, inArray } from 'drizzle-orm';
import { area, currentPlan, goalsOf, type Tx } from '@tsundoku/db';
import type { GoalFacts, GoalsById } from '#src/modules/journal/journal.types.ts';

/** The goals of `userId` among `goalIds`, with what the push rules read of each. */
export async function goalsForPush(
	tx: Tx,
	userId: string,
	goalIds: readonly string[],
): Promise<GoalsById> {
	const wanted = new Set(goalIds);
	const goals = (await goalsOf(tx, userId)).filter((g) => wanted.has(g.id));
	const out = new Map<string, GoalFacts>();
	if (goals.length === 0) return out;
	const areas = await tx
		.select({ id: area.id, goalId: area.goalId })
		.from(area)
		.where(
			and(
				eq(area.userId, userId),
				inArray(
					area.goalId,
					goals.map((g) => g.id),
				),
			),
		);
	for (const g of goals) {
		const plan = await currentPlan(tx, userId, g.id);
		out.set(g.id, {
			status: g.status,
			timezone: g.timezone,
			activityIds: new Set(
				plan?.curriculum.areas.flatMap((a) =>
					a.milestones.flatMap((m) => m.activities.map((x) => x.id)),
				) ?? [],
			),
			areaIds: new Set(areas.filter((a) => a.goalId === g.id).map((a) => a.id)),
		});
	}
	return out;
}
