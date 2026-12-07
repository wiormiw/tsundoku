import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { asUser, goalsOf } from '@tsundoku/db';
import type { DraftView, ModelPlan } from '@tsundoku/contracts';
import { ok } from '@tsundoku/lib/result';
import type { LlmMessage } from '#src/infra/types.ts';
import type { WorkerPool } from '#src/infra/worker-pool.ts';
import { createGoal } from '#src/modules/goals/use-cases/create-goal.ts';
import { revisePlan } from '#src/modules/goals/use-cases/revise-plan.ts';
import type { PlannerModuleDeps } from '#src/modules/planner/planner.types.ts';
import { getDraft } from '#src/modules/planner/use-cases/get-draft.ts';
import { requestDraft } from '#src/modules/planner/use-cases/request-draft.ts';
import { writeDraft } from '#src/modules/planner/use-cases/write-draft.ts';
import { createBody, goalsDeps } from './modules/goals/support.ts';
import { engine } from './support/engine.ts';
import { defaults } from './support/env.ts';
import {
	app,
	createRunningGoal,
	live,
	makeUser,
	never,
	progressDeps,
	removeUsers,
	startPool,
	stateLoader,
} from './support/progress-world.ts';

let pool: WorkerPool;
beforeAll(async () => {
	if (live) pool = await startPool();
});
afterAll(async () => {
	await removeUsers();
	await pool?.[Symbol.asyncDispose]();
});

const activity = { name: 'Read', unit: 'pages' as const, floor: 5, stretch: 3 };
const plan = (days: number, over = {}): ModelPlan => ({
	areas: [{ milestones: [{ title: 'Start', days, activities: [{ ...activity, ...over }] }] }],
});

/** A planner whose model gives `answers` in turn, and remembers what it was asked. */
function world(...answers: (ModelPlan | string | undefined)[]) {
	const { deps: progress, clock } = progressDeps(pool);
	const asked: LlmMessage[][] = [];
	const sent: unknown[] = [];
	const deps: PlannerModuleDeps = {
		database: app,
		logger: progress.logger,
		clock,
		llm: {
			enabled: true,
			complete: async (messages) => {
				asked.push([...messages]);
				const answer = answers.shift();
				const content = typeof answer === 'object' ? JSON.stringify(answer) : answer;
				return content === undefined ? undefined : { content, provider: 'primary' };
			},
		},
		transcripts: { read: async (url) => (url.includes('mute') ? undefined : 'x'.repeat(50_000)) },
		limit: { consume: async () => ({ allowed: true, retryAfter: null }) },
		dailyMax: defaults.DRAFT_DAILY_MAX,
		draftTimeoutMs: defaults.DRAFT_TIMEOUT_MS,
		transcriptMaxChars: defaults.TRANSCRIPT_MAX_CHARS,
		engine,
		loadState: stateLoader(progress),
		revisionMaxRatio: defaults.PLAN_REVISION_MAX_RATIO,
		publish: (_user, event) => void sent.push(event),
	};
	const draft = async (userId: string, goalId: string, body = {}): Promise<DraftView> => {
		const asking = await requestDraft(deps, { userId, goalId, body }, never);
		if (!asking.ok) throw asking.error;
		const job = { userId, goalId, draftId: asking.value.id };
		expect(await writeDraft(deps, job, never)).toEqual(ok(undefined));
		const got = await getDraft(deps, { userId, goalId }, never);
		if (!got.ok) throw got.error;
		return got.value;
	};
	return { deps, asked, sent, draft, clock };
}

async function newGoal(userId: string): Promise<string> {
	const made = await createGoal(goalsDeps(app), { userId, body: createBody(1) }, never);
	if (!made.ok) throw made.error;
	return made.value.id;
}

describe.skipIf(!live)('AI drafts', () => {
	test("a first plan: ids made here, the range covered, the user's devices told", async () => {
		const userId = await makeUser();
		const goalId = await newGoal(userId);
		const w = world(`<think>{hm}</think>\`\`\`json\n${JSON.stringify(plan(28))}\n\`\`\``);
		const draft = await w.draft(userId, goalId, { instructions: 'gently' });
		expect(draft).toMatchObject({ state: 'proposed', error: null });
		const milestone = draft.proposal!.areas[0]!.milestones[0]!;
		// 28 days for a goal of 30, and a stretch under the floor: both mended.
		expect(milestone).toMatchObject({ days: 30, activities: [{ floor: 5, stretch: 5 }] });
		expect(w.sent).toEqual([{ type: 'draft.updated', v: 1, data: { goalId, state: 'proposed' } }]);
		expect(w.asked[0]![1]!.content).toContain('gently');
	});

	test("a model milestone's trial comes through into the draft; a revision shows it to the model", async () => {
		const userId = await makeUser();
		const goalId = await newGoal(userId);
		const withTrial = plan(30);
		const trial = {
			task: 'Explain it',
			evidence: 'code' as const,
			criteria: ['names the invariant'],
		};
		withTrial.areas[0]!.milestones[0]!.trial = { ...trial, timeLimitMin: null };
		const w = world(withTrial);
		const draft = await w.draft(userId, goalId);
		expect(draft.proposal!.areas[0]!.milestones[0]!.trial).toEqual(trial);
		expect(w.asked[0]![0]!.content).toContain('"trial"');
	});

	test('a revision shows the model the trials of the present plan', async () => {
		const userId = await makeUser();
		const trial = { task: 'Explain it', evidence: 'text' as const, criteria: ['names it'] };
		const { goalId } = await createRunningGoal(
			userId,
			undefined,
			undefined,
			({ areaId, activityId }) => ({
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
										name: 'Practise',
										unit: 'minutes',
										floor: 10,
										stretch: 30,
										cadence: { kind: 'daily' },
									},
								],
								trial,
							},
						],
					},
				],
			}),
		);
		const w = world(plan(30));
		await w.draft(userId, goalId);
		const asked = JSON.parse(w.asked[0]![1]!.content) as { presentPlan: ModelPlan };
		expect(asked.presentPlan.areas[0]!.milestones[0]!.trial).toEqual(trial);
	});

	test('a model trial with five criteria is sent back, then the draft fails', async () => {
		const userId = await makeUser();
		const goalId = await newGoal(userId);
		const bad = plan(30);
		bad.areas[0]!.milestones[0]!.trial = {
			task: 't',
			evidence: 'text',
			criteria: ['a', 'b', 'c', 'd', 'e'],
		};
		expect(await world(bad, bad).draft(userId, goalId)).toMatchObject({ error: 'invalid_plan' });
	});

	test('an answer that breaks the rules is sent back once, then the draft fails', async () => {
		const userId = await makeUser();
		const goalId = await newGoal(userId);
		const mended = world('not json', plan(30));
		expect((await mended.draft(userId, goalId)).state).toBe('proposed');
		expect(mended.asked[1]!.at(-1)!.content).toContain('not one JSON object');
		expect(await world('no', 'no').draft(userId, goalId)).toMatchObject({ error: 'invalid_plan' });
		expect(await world(undefined).draft(userId, goalId)).toMatchObject({ error: 'ai_unavailable' });
	});

	test("a revision keeps the plan's ids through refs, and its approval accepts it", async () => {
		const userId = await makeUser();
		const { goalId, activityId } = await createRunningGoal(userId);
		const kept = { ref: 'r2', name: 'Practise', unit: 'minutes' as const, floor: 10, stretch: 30 };
		const same = plan(30, kept);
		same.areas[0]!.milestones[0]!.ref = 'r1';
		// A change past the 30 % limit first, then what it keeps.
		const w = world(plan(30), same);
		const draft = await w.draft(userId, goalId);
		expect(w.asked).toHaveLength(2);
		expect(draft.proposal!.areas[0]!.milestones[0]!.activities[0]!.id).toBe(activityId);
		const revising = { ...goalsDeps(app), clock: w.clock, loadState: w.deps.loadState };
		const body = { curriculum: draft.proposal! };
		expect(await revisePlan(revising, { userId, goalId, body }, never)).toMatchObject({ ok: true });
	});

	test('a video becomes the material, cut to size; one that says nothing fails the draft', async () => {
		const userId = await makeUser();
		const goalId = await newGoal(userId);
		const w = world(plan(30));
		const draft = await w.draft(userId, goalId, { videoUrl: 'https://youtu.be/abc' });
		expect(draft.state).toBe('proposed');
		const asked = JSON.parse(w.asked[0]![1]!.content) as { transcript: string };
		expect(asked.transcript).toHaveLength(defaults.TRANSCRIPT_MAX_CHARS);
		const mute = await w.draft(userId, goalId, { videoUrl: 'https://youtu.be/mute' });
		expect(mute).toMatchObject({ state: 'failed', error: 'no_transcript' });
	});

	test('a second request joins the first; a stale one is replaced and its late answer dropped', async () => {
		const userId = await makeUser();
		const goalId = await newGoal(userId);
		const { deps, clock, sent } = world(plan(30));
		const ask = async () => {
			const r = await requestDraft(deps, { userId, goalId, body: {} }, never);
			if (!r.ok) throw r.error;
			return r.value.id;
		};
		const first = await ask();
		expect(await ask()).toBe(first);
		clock.advance({ milliseconds: defaults.DRAFT_TIMEOUT_MS });
		expect(await ask()).not.toBe(first);
		await writeDraft(deps, { userId, goalId, draftId: first }, never);
		expect(sent).toEqual([]);
	});

	test('off, over budget, or not their goal', async () => {
		const userId = await makeUser();
		const goalId = await newGoal(userId);
		const { deps } = world();
		const ask = async (over: Partial<PlannerModuleDeps>, who = userId) => {
			const r = await requestDraft({ ...deps, ...over }, { userId: who, goalId, body: {} }, never);
			return r.ok ? 'ok' : r.error.code;
		};
		expect(await ask({ llm: { ...deps.llm, enabled: false } })).toBe('planner.ai_off');
		expect(await ask({}, await makeUser())).toBe('goals.not_found');
		const limit = { consume: async () => ({ allowed: false, retryAfter: 60 }) };
		expect(await ask({ limit })).toBe('common.request.rate_limited');
		await asUser(app, { userId, signal: never, operation: 'test' }, async (tx) => {
			await tx.execute(sql`insert into user_settings (user_id, llm_enabled) values (${userId}, false)
				on conflict (user_id) do update set llm_enabled = false`);
			return ok((await goalsOf(tx, userId)).length);
		});
		expect(await ask({})).toBe('planner.ai_off');
	});
});
