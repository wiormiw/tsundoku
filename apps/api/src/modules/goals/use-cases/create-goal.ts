import { activeAreaCount, appendFacts, asUser, goalViews, insertGoal } from '@tsundoku/db';
import { MAX_GOAL_AREAS, type GoalView } from '@tsundoku/contracts';
import { CombinationLocked, StartDateInPast, type AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { CreateGoalInput, GoalsModuleDeps } from '#src/modules/goals/goals.types.ts';
import { lockGoalCreation, readTimezone } from '#src/modules/goals/repository/goals.repository.ts';

/**
 * Creates a goal as drafting, with its areas and its `goal.created` fact, in one transaction. At
 * most three areas are open across a user's goals: the count is taken under a per-user lock so two
 * creates cannot both pass it.
 */
export async function createGoal(
	deps: GoalsModuleDeps,
	input: CreateGoalInput,
	signal: AbortSignal,
): Promise<Result<GoalView, AppError>> {
	const { userId, body } = input;
	// Set inside the transaction, published only once it has committed.
	let lastSeq: string | undefined;
	const result = await asUser(
		deps.database,
		{ userId, signal, operation: 'goals.create', logger: deps.logger },
		async (tx) => {
			await lockGoalCreation(tx, userId);
			if ((await activeAreaCount(tx, userId)) + body.areas.length > MAX_GOAL_AREAS) {
				return err(new CombinationLocked());
			}
			const timezone = await readTimezone(tx, userId);
			const now = deps.clock.now();
			const today = now.toZonedDateTimeISO(timezone).toPlainDate();
			if (Temporal.PlainDate.compare(Temporal.PlainDate.from(body.startDate), today) < 0) {
				return err(
					new StartDateInPast(undefined, { details: { today: today.toString(), timezone } }),
				);
			}

			const id = Bun.randomUUIDv7();
			const areas = body.areas.map((a, position) => ({
				id: Bun.randomUUIDv7(),
				name: a.name,
				position,
			}));
			const row = await insertGoal(tx, {
				id,
				userId,
				title: body.title,
				status: 'drafting',
				rangeActiveDays: body.rangeActiveDays,
				startDate: body.startDate,
				timezone,
				offlineCapPerMonth: body.offlineCapPerMonth ?? null,
				areas,
			});
			const appended = await appendFacts(tx, userId, [
				{
					id: Bun.randomUUIDv7(),
					goalId: id,
					type: 'goal.created',
					v: 1,
					occurredAt: now.toString({ smallestUnit: 'millisecond' }),
					data: {
						title: body.title,
						areas: areas.map(({ id: areaId, name }) => ({ id: areaId, name })),
						rangeActiveDays: body.rangeActiveDays,
						startDate: body.startDate,
						timezone,
						caps:
							body.offlineCapPerMonth === undefined
								? {}
								: { offlinePerMonth: body.offlineCapPerMonth },
					},
				},
			]);
			if (!appended.ok) return err(appended.error);
			lastSeq = appended.value.appended.at(-1)?.seq;
			const [view] = await goalViews(tx, userId, [row]);
			return ok(view!);
		},
	);
	if (result.ok && lastSeq !== undefined) {
		deps.publish(input.userId, { type: 'facts.appended', v: 1, data: { lastSeq } });
	}
	return result;
}
