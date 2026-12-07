import type { GoalRow, trialAttempt } from '@tsundoku/db';
import type {
	AiGrading,
	AnswersBody,
	HelpBody,
	HelpRung,
	HelpState,
	CriterionResult,
	Followup,
	Milestone,
	TrialEvidence,
	SaveAttemptBody,
	SelfScoreBody,
	TrialAttemptView,
} from '@tsundoku/contracts';
import type { AiWorkDeps, HintStore, RateLimitStore } from '#src/infra/types.ts';
import type { GoalLookup } from '#src/shared/db/types.ts';

/** `limit` and `dailyMax` count started attempts (`TRIAL_DAILY_MAX`). */
export interface TrialsModuleDeps extends AiWorkDeps {
	/** The names of the providers grading goes to, in order. */
	providers: readonly string[];
	/** `TRIAL_PASS_MARK`. */
	passMark: number;
	/** `TRIAL_FOLLOWUPS`: questions the grader asks per attempt. */
	followups: number;
	/** Counts a user's hints against `helpDailyMax` (`HELP_DAILY_MAX`) a day. */
	helpLimit: RateLimitStore;
	helpDailyMax: number;
	/** `HELP_TTL_S`: how long a hint is kept. */
	helpTtlS: number;
	hints: HintStore;
}

export type AttemptRow = typeof trialAttempt.$inferSelect;

export interface MilestoneLookup extends GoalLookup {
	milestoneId: string;
}

export interface AttemptLookup {
	userId: string;
	attemptId: string;
}

export interface SaveAttemptInput extends AttemptLookup {
	body: SaveAttemptBody;
}

/** A started or resumed attempt; `created` tells the router 201 from 200. */
export interface StartedAttempt {
	attempt: TrialAttemptView;
	created: boolean;
}

/** A milestone of the plan in force, with the active day it starts on (0 for the first). */
export interface PlacedMilestone {
	milestone: Milestone;
	startDay: number;
}

/** What every trial step needs to know of the goal. */
export interface GoalTrials {
	goal: GoalRow;
	/** In plan order: by area, then by milestone. */
	milestones: PlacedMilestone[];
	/** Closed active days; a milestone has started when its `startDay` is at most this. */
	activeDaysUsed: number;
	aiGrading: AiGrading;
}

export interface SelfScoreInput extends AttemptLookup {
	body: SelfScoreBody;
}

/** What both prompts show of the attempt. */
export interface AttemptMaterial extends Pick<
	TrialAttemptView,
	'rubric' | 'explanation' | 'evidence'
> {
	title: string;
	/** Required here: only a submitted attempt reaches a prompt. */
	evidence: TrialEvidence;
}

export interface FollowupInput extends AttemptMaterial {
	count: number;
	/** Question texts of this milestone's earlier attempts: never asked again. */
	earlierQuestions: string[];
}

export interface GradeInput extends AttemptMaterial {
	followups: Followup[];
	criteria: string[];
}

/** A grade the server accepts: every criterion, in rubric order, each with the user's words. */
export interface CheckedGrade {
	criteria: CriterionResult[];
	practise: string[];
}

export interface AnswerInput extends AttemptLookup {
	body: AnswersBody;
}

/** A model answer that passed its checks, and who gave it. */
export interface CheckedAnswer<T> {
	value: T;
	provider: string;
}

/** An attempt a job works on, with what the prompts need beyond the row. */
export interface AttemptAtWork {
	row: AttemptRow;
	title: string;
	/** Question texts of the milestone's other attempts. */
	earlierQuestions: string[];
}

/** What a job writes when it moves an attempt on. */
export type AttemptChange = Partial<AttemptRow> & Pick<AttemptRow, 'state'>;

export interface HelpInput extends GoalLookup {
	activityId: string;
	body: HelpBody;
}

export interface HelpLookup {
	userId: string;
	requestId: string;
}

/** What the hint prompt is told: the stuck activity, where it sits, and what blocks. */
export interface HelpAsk {
	rung: HelpRung;
	blocker: string;
	activity: string;
	deliverable?: string;
	milestone: string;
}

/** A help request as Valkey keeps it, then with its hint. */
export interface HelpRecord extends HelpAsk {
	state: HelpState;
	hint?: string;
}
