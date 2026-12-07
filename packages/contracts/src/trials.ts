import * as v from 'valibot';
import { Trial } from './curriculum.ts';
import { Instant } from './facts.ts';
import { Count, PositiveInt, Uuid } from './primitives.ts';

/** An attempt's life: drafting, then the AI asks, the user answers, the AI grades. */
export const TRIAL_ATTEMPT_STATES = [
	'drafting',
	'asking',
	'answering',
	'grading',
	'passed',
	'not_yet',
	'grading_failed',
] as const;
export type TrialAttemptState = (typeof TRIAL_ATTEMPT_STATES)[number];

/** Still open: starting the milestone's trial again comes back to it. */
export const OPEN_ATTEMPT_STATES = [
	'drafting',
	'asking',
	'answering',
	'grading',
	'grading_failed',
] as const satisfies readonly TrialAttemptState[];

/** The rungs of help when stuck: a question that points the way, the approach, the whole explanation. */
export const HELP_RUNGS = ['nudge', 'approach', 'explain'] as const;
export type HelpRung = (typeof HELP_RUNGS)[number];

export const HELP_STATES = ['pending', 'ready', 'failed'] as const;
export type HelpState = (typeof HELP_STATES)[number];

/** `off` when the server has no AI provider or the user turned AI off: attempts are then self-scored. */
export const AI_GRADING = ['available', 'off'] as const;
export type AiGrading = (typeof AI_GRADING)[number];

const prose = (max: number) => v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(max));
const Score = v.picklist([0, 1, 2]);

/** The practice part, shaped by the trial's `evidence`. */
export const TrialEvidence = v.variant('kind', [
	v.object({
		kind: v.literal('code'),
		snippet: prose(20_000),
		timeTakenMin: v.optional(PositiveInt),
		testsPassed: v.optional(Count),
		testsTotal: v.optional(PositiveInt),
	}),
	v.object({
		kind: v.literal('figures'),
		figures: v.pipe(
			v.array(
				v.object({
					label: prose(80),
					value: v.pipe(v.number(), v.finite()),
					unit: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(20))),
				}),
			),
			v.minLength(1),
			v.maxLength(12),
		),
		habit: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
	}),
	v.object({ kind: v.literal('text'), answer: prose(20_000) }),
]);
export type TrialEvidence = v.InferOutput<typeof TrialEvidence>;

/** `PUT /attempts/:id`: the explanation and evidence so far (autosaved while drafting). */
export const SaveAttemptBody = v.object({
	explanation: v.pipe(v.string(), v.maxLength(20_000)),
	evidence: v.optional(TrialEvidence),
});
export type SaveAttemptBody = v.InferOutput<typeof SaveAttemptBody>;

/** `POST /attempts/:id/answers`: one answer per follow-up question, in order. */
export const AnswersBody = v.object({
	answers: v.pipe(v.array(prose(5000)), v.minLength(1), v.maxLength(3)),
});
export type AnswersBody = v.InferOutput<typeof AnswersBody>;

/** `POST /attempts/:id/self-score`: when AI can't grade, the user scores each criterion. */
export const SelfScoreBody = v.object({
	scores: v.pipe(
		v.array(
			v.object({ criterion: v.pipe(v.string(), v.minLength(1)), score: Score, reason: prose(500) }),
		),
		v.minLength(1),
		v.maxLength(7),
	),
});
export type SelfScoreBody = v.InferOutput<typeof SelfScoreBody>;

/** One criterion's score: 0 not met, 1 partly, 2 met; the AI quotes the user's words it rests on. */
export const CriterionResult = v.object({
	criterion: v.string(),
	score: Score,
	quote: v.optional(v.string()),
	reason: v.string(),
});
export type CriterionResult = v.InferOutput<typeof CriterionResult>;

export const TrialResult = v.object({
	criteria: v.array(CriterionResult),
	score: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100)),
	passed: v.boolean(),
	overTime: v.boolean(),
	/** What to practise before the next attempt; empty when passed or self-scored. */
	practise: v.array(v.string()),
});
export type TrialResult = v.InferOutput<typeof TrialResult>;

export const Followup = v.object({ question: v.string(), answer: v.optional(v.string()) });
export type Followup = v.InferOutput<typeof Followup>;

export const TrialAttemptView = v.object({
	id: Uuid,
	goalId: Uuid,
	milestoneId: Uuid,
	state: v.picklist(TRIAL_ATTEMPT_STATES),
	/** The trial as it was when the attempt started: its bar never moves. */
	rubric: Trial,
	explanation: v.string(),
	evidence: v.optional(TrialEvidence),
	followups: v.array(Followup),
	result: v.optional(TrialResult),
	selfScored: v.boolean(),
	/** The AI provider that graded it. */
	provider: v.optional(v.string()),
	startedAt: Instant,
	submittedAt: v.optional(Instant),
	/** `startedAt` plus the time limit, for a timed trial. */
	deadline: v.optional(Instant),
});
export type TrialAttemptView = v.InferOutput<typeof TrialAttemptView>;

export const TrialMilestone = v.object({
	milestoneId: Uuid,
	title: v.string(),
	trial: v.optional(Trial),
	/** Times help was asked for on this milestone's activities; information, never a score. */
	helpCount: Count,
	/** Whether its first active day has come: only then can an attempt start. */
	started: v.boolean(),
	/** Newest first. */
	attempts: v.array(TrialAttemptView),
});
export type TrialMilestone = v.InferOutput<typeof TrialMilestone>;

/** `GET /goals/:id/trials`: every milestone of the current plan in order, with its attempts. */
export const TrialRecordView = v.object({
	aiGrading: v.picklist(AI_GRADING),
	/** The providers grading may go to, in order: named above the evidence field. */
	providers: v.array(v.string()),
	milestones: v.array(TrialMilestone),
});
export type TrialRecordView = v.InferOutput<typeof TrialRecordView>;

/** `POST /goals/:id/activities/:aid/help`. */
export const HelpBody = v.object({ rung: v.picklist(HELP_RUNGS), blocker: prose(1000) });
export type HelpBody = v.InferOutput<typeof HelpBody>;

/** `GET /help/:id`: a hint, kept a day and never on the record. */
export const HelpView = v.object({
	requestId: Uuid,
	state: v.picklist(HELP_STATES),
	hint: v.optional(v.string()),
});
export type HelpView = v.InferOutput<typeof HelpView>;

// What the model writes when it examines an attempt; the server checks it before keeping anything.
const said = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2000));
export const ModelFollowups = v.object({ questions: v.array(said) });
export type ModelFollowups = v.InferOutput<typeof ModelFollowups>;

export const ModelGrade = v.object({
	criteria: v.array(v.object({ criterion: v.string(), score: Score, quote: said, reason: said })),
	practise: v.optional(v.array(said), []),
});
export type ModelGrade = v.InferOutput<typeof ModelGrade>;

export const ModelHint = v.object({
	hint: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(6000)),
});
export type ModelHint = v.InferOutput<typeof ModelHint>;
