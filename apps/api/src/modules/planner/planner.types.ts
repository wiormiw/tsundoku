import type { Curriculum, GoalView, JobPayload, RequestDraftBody } from '@tsundoku/contracts';
import type {
	Llm,
	PlanningDeps,
	PlanRevision,
	RateLimitStore,
	TranscriptSource,
} from '#src/infra/types.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

export interface PlannerModuleDeps extends PlanningDeps {
	llm: Llm;
	transcripts: TranscriptSource;
	/** Counts a user's drafts against `DRAFT_DAILY_MAX`. */
	limit: RateLimitStore;
	dailyMax: number;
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
