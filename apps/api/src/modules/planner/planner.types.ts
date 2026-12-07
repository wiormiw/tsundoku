import type { Curriculum, GoalView, JobPayload, RequestDraftBody } from '@tsundoku/contracts';
import type { AiWorkDeps, PlanRevision, TranscriptSource } from '#src/infra/types.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

/** `dailyMax` is `DRAFT_DAILY_MAX`. */
export interface PlannerModuleDeps extends AiWorkDeps {
	transcripts: TranscriptSource;
	/** `DRAFT_TIMEOUT_MS`: a draft still requested after this is one nobody is writing. */
	draftTimeoutMs: number;
	/** `TRANSCRIPT_MAX_CHARS`. */
	transcriptMaxChars: number;
}

export interface RequestDraftInput extends GoalLookup {
	body: RequestDraftBody;
}

export type WriteDraftInput = JobPayload<'plan.draft'>;

/** What a draft is for: the goal, the active days it must cover, and the plan it changes, if any. */
export interface DraftScope {
	goal: GoalView;
	rangeActiveDays: number;
	revision?: PlanRevision;
}

/** What the user and the video add to the goal itself. */
export interface DraftWishes {
	instructions?: string | null;
	transcript?: string | undefined;
}

/** The plan in force from today's milestone on, by area, with what came before it. */
export interface Remaining {
	past: Curriculum['areas'][number]['milestones'];
	next: Curriculum['areas'][number]['milestones'];
}
