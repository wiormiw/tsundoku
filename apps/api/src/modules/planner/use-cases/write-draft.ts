import { asUser, currentPlan, goalViews, goalsOf } from '@tsundoku/db';
import type { Curriculum, DraftError } from '@tsundoku/contracts';
import type { AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import { localDate } from '@tsundoku/lib/time';
import type {
	DraftScope,
	DraftWishes,
	PlannerModuleDeps,
	WriteDraftInput,
} from '#src/modules/planner/planner.types.ts';
import { findDraft, finishDraft } from '#src/modules/planner/repository/planner.repository.ts';
import { draftPrompt } from '#src/modules/planner/use-cases/draft-prompt.ts';
import { readModelPlan } from '#src/modules/planner/use-cases/read-model-plan.ts';

/**
 * Writes the draft a user asked for and tells their devices. However it goes the draft ends:
 * proposed, or failed with the reason. A draft already written, or replaced by a newer request, is
 * left alone, so running twice does no harm.
 */
export async function writeDraft(
	deps: PlannerModuleDeps,
	input: WriteDraftInput,
	signal: AbortSignal,
): Promise<Result<void, AppError>> {
	const { userId, goalId, draftId } = input;
	const options = { userId, signal, operation: 'planner.write_draft', logger: deps.logger };
	const found = await asUser(deps.database, options, async (tx) => {
		const draft = await findDraft(tx, userId, goalId);
		const row = (await goalsOf(tx, userId)).find((g) => g.id === goalId);
		if (draft?.id !== draftId || draft.state !== 'requested' || !row) return ok(undefined);
		const [goal] = await goalViews(tx, userId, [row]);
		return ok({ draft, goal: goal!, plan: await currentPlan(tx, userId, goalId) });
	});
	if (found.value === undefined) return ok(undefined);
	const { draft, goal, plan } = found.value;

	let scope: DraftScope = { goal, rangeActiveDays: goal.rangeActiveDays };
	if (plan !== undefined) {
		const today = localDate(deps.clock.now().toString(), goal.timezone).toString();
		const state = await deps.loadState({ userId, goalId, today }, signal);
		if (!state.ok) return state;
		const prolonging = state.value.phase === 'retrospective';
		scope = {
			goal,
			rangeActiveDays:
				state.value.activeDaysTotal + (prolonging ? (draft.extraActiveDays ?? 0) : 0),
			revision: {
				current: plan.curriculum,
				activeDaysUsed: state.value.activeDaysUsed,
				...(!prolonging && { maxChanged: deps.revisionMaxRatio }),
			},
		};
	}

	const transcript = draft.videoUrl
		? await deps.transcripts.read(draft.videoUrl, signal)
		: undefined;
	const proposal: Result<Curriculum, DraftError> =
		draft.videoUrl && transcript === undefined
			? err('no_transcript')
			: await propose(
					deps,
					scope,
					{
						instructions: draft.instructions,
						transcript: transcript?.slice(0, deps.transcriptMaxChars),
					},
					signal,
				);

	const state = proposal.ok ? 'proposed' : 'failed';
	const written = await asUser(deps.database, options, async (tx) =>
		ok(
			await finishDraft(tx, userId, draftId, {
				state,
				proposal: proposal.ok ? proposal.value : null,
				error: proposal.ok ? null : proposal.error,
			}),
		),
	);
	if (written.value) {
		deps.publish(userId, { type: 'draft.updated', v: 1, data: { goalId, state } });
	}
	return ok(undefined);
}

/** Asks the model, checks the answer by the rules an approval will, and lets it mend it once. */
async function propose(
	deps: PlannerModuleDeps,
	scope: DraftScope,
	wishes: DraftWishes,
	signal: AbortSignal,
): Promise<Result<Curriculum, DraftError>> {
	const { goal, rangeActiveDays, revision } = scope;
	const messages = draftPrompt(scope, wishes);
	for (let attempt = 0; attempt < 2; attempt++) {
		const answer = await deps.llm.complete(messages, signal);
		if (answer === undefined) return err('ai_unavailable');
		const plan = readModelPlan(answer.content, scope);
		let problem: string;
		if (plan.ok) {
			const header = { areaIds: goal.areas.map((a) => a.id), rangeActiveDays };
			const issues = deps.engine.validateCurriculum(plan.value, header, revision);
			if (issues.length === 0) return plan;
			problem = issues.map((i) => i.message).join('\n');
		} else {
			problem = plan.error;
		}
		messages.push(
			{ role: 'assistant', content: answer.content },
			{
				role: 'user',
				content: `That does not work:\n${problem}\nAnswer with the whole corrected JSON.`,
			},
		);
	}
	return err('invalid_plan');
}
