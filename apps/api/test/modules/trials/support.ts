import { asUser, insertPlan } from '@tsundoku/db';
import type { Curriculum, Trial } from '@tsundoku/contracts';
import { ok } from '@tsundoku/lib/result';
import type { LlmAnswer, LlmMessage } from '#src/infra/types.ts';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import type { TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';
import { engine } from '../../support/engine.ts';
import { defaults } from '../../support/env.ts';
import { memoryHints } from '../../support/hints.ts';
import { unlimited } from '../../support/rate-limit.ts';
import {
	app,
	createRunningGoal,
	makeUser,
	never,
	progressDeps,
	stateLoader,
	type PlanIds,
} from '../../support/progress-world.ts';

export const trial: Trial = {
	task: 'Explain two pointers and solve one problem with it',
	evidence: 'text',
	criteria: ['names why sorted order matters'],
};

/** Two 30-day milestones in one area, each with its trial (null for none). */
export const twoMilestones =
	(first: Trial | null = trial, second: Trial | null = trial) =>
	({ areaId, activityId }: PlanIds): Curriculum => ({
		areas: [
			{
				id: areaId,
				name: 'A',
				milestones: [
					{
						id: Bun.randomUUIDv7(),
						title: 'Two pointers',
						days: 30,
						activities: [
							{
								id: activityId,
								name: 'Practise',
								unit: 'minutes',
								floor: 10,
								stretch: 30,
								cadence: { kind: 'daily' },
								deliverable: 'Solve 3 problems',
							},
						],
						...(first ? { trial: first } : {}),
					},
					{
						id: Bun.randomUUIDv7(),
						title: 'Sliding window',
						days: 30,
						activities: [
							{
								id: Bun.randomUUIDv7(),
								name: 'Window',
								unit: 'minutes',
								floor: 10,
								stretch: 30,
								cadence: { kind: 'daily' },
							},
						],
						...(second ? { trial: second } : {}),
					},
				],
			},
		],
	});

export type Reply = string | object | undefined;

/** A model that gives `replies` in turn (objects as JSON), and remembers what it was asked. */
export function fakeLlm(replies: Reply[], provider = 'primary') {
	const asked: {
		messages: LlmMessage[];
		temperature: number | undefined;
		provider: string | undefined;
	}[] = [];
	return {
		asked,
		llm: {
			enabled: true,
			complete: async (
				messages: readonly LlmMessage[],
				_signal: AbortSignal,
				options?: { temperature: number; provider?: string },
			): Promise<LlmAnswer | undefined> => {
				asked.push({
					messages: [...messages],
					temperature: options?.temperature,
					provider: options?.provider,
				});
				const reply = replies.shift();
				if (reply === undefined) return undefined;
				return {
					content: typeof reply === 'string' ? reply : JSON.stringify(reply),
					provider: options?.provider ?? provider,
				};
			},
		},
	};
}

/** Trials deps over a real pool, with a fake model and no limits unless given. */
export function trialsWorld(
	pool: WorkerPool,
	replies: Reply[] = [],
	over: Partial<TrialsModuleDeps> = {},
) {
	const { deps: progress, clock } = progressDeps(pool);
	const sent: unknown[] = [];
	const model = fakeLlm(replies);
	const deps: TrialsModuleDeps = {
		database: app,
		logger: progress.logger,
		clock,
		engine,
		loadState: stateLoader(progress),
		revisionMaxRatio: defaults.PLAN_REVISION_MAX_RATIO,
		publish: (_user, event) => void sent.push(event),
		llm: model.llm,
		limit: unlimited,
		helpLimit: unlimited,
		hints: memoryHints(clock),
		helpDailyMax: defaults.HELP_DAILY_MAX,
		helpTtlS: defaults.HELP_TTL_S,
		providers: ['primary', 'fallback'],
		passMark: defaults.TRIAL_PASS_MARK,
		followups: defaults.TRIAL_FOLLOWUPS,
		dailyMax: defaults.TRIAL_DAILY_MAX,
		...over,
	};
	return { deps, sent, clock, asked: model.asked };
}

/** A user with a running two-milestone goal; the ids of both milestones. */
export async function goalWithTrials(first: Trial | null = trial, second: Trial | null = trial) {
	const userId = await makeUser();
	const shape = twoMilestones(first, second);
	let curriculum: Curriculum | undefined;
	const made = await createRunningGoal(userId, undefined, undefined, (ids) => {
		curriculum = shape(ids);
		return curriculum;
	});
	const [m1, m2] = curriculum!.areas[0]!.milestones;
	return { userId, ...made, curriculum: curriculum!, m1: m1!.id, m2: m2!.id };
}

/** Writes the next plan version as the API would on a revision (the fold is not involved). */
export async function replacePlan(userId: string, goalId: string, curriculum: Curriculum) {
	await asUser(app, { userId, signal: never, operation: 'test.plan' }, async (tx) => {
		await insertPlan(tx, {
			goalId,
			userId,
			version: 2,
			curriculum,
			approvedAt: '2026-11-21T11:00:00Z',
		});
		return ok(undefined);
	});
}

/** Sets an attempt's columns as the owner (a clock the API never offers). */
export { owner } from '../../support/progress-world.ts';
