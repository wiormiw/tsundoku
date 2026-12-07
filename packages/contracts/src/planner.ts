import * as v from 'valibot';
import { Curriculum, TRIAL_EVIDENCE, UNITS, Weekday } from './curriculum.ts';
import { Instant } from './facts.ts';
import { GOAL_RANGE_ACTIVE_DAYS } from './goals.ts';
import { ActivityAmount, PositiveInt, Uuid } from './primitives.ts';

/** Where a video may come from; the server fetches it, so nothing else is let through. */
export const VIDEO_HOSTS = ['youtube.com', 'youtu.be', 'instagram.com'] as const;

const VideoUrl = v.pipe(
	v.string(),
	v.maxLength(500),
	v.url(),
	v.check((text) => {
		const { protocol, hostname } = new URL(text);
		const host = hostname.replace(/^(?:www|m|music)\./, '');
		return protocol === 'https:' && (VIDEO_HOSTS as readonly string[]).includes(host);
	}, 'must be an https link to YouTube or Instagram'),
);

/**
 * `POST /goals/:id/draft`: asks the AI for a plan, to edit and approve. A drafting goal gets its
 * first plan, a running one a small revision, one in retrospective a plan for `extraActiveDays` more.
 */
export const RequestDraftBody = v.object({
	instructions: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(2000))),
	/** A video whose transcript the plan is made from. */
	videoUrl: v.optional(VideoUrl),
	extraActiveDays: v.optional(v.pipe(PositiveInt, v.maxValue(GOAL_RANGE_ACTIVE_DAYS.max))),
});
export type RequestDraftBody = v.InferOutput<typeof RequestDraftBody>;

export const DRAFT_STATES = ['requested', 'proposed', 'failed'] as const;
export type DraftState = (typeof DRAFT_STATES)[number];

/** Why a draft failed; the plan can always be written by hand. */
export const DRAFT_ERRORS = ['ai_unavailable', 'no_transcript', 'invalid_plan'] as const;
export type DraftError = (typeof DRAFT_ERRORS)[number];

/** `GET /goals/:id/draft`: the goal's latest draft. Approving it is approving its `proposal`. */
export const DraftView = v.object({
	id: Uuid,
	state: v.picklist(DRAFT_STATES),
	proposal: v.nullable(Curriculum),
	error: v.nullable(v.picklist(DRAFT_ERRORS)),
	requestedAt: Instant,
});
export type DraftView = v.InferOutput<typeof DraftView>;

// What the model writes. No ids: models invent bad ones. `ref` names something of the present plan
// it keeps, and the server puts the ids back.
const text = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500));
export const ModelActivity = v.object({
	ref: v.nullish(v.string()),
	name: text,
	unit: v.picklist(UNITS),
	floor: ActivityAmount,
	stretch: v.nullish(ActivityAmount),
	weekdays: v.nullish(v.array(Weekday)),
	deliverable: v.nullish(v.string()),
});
export type ModelActivity = v.InferOutput<typeof ModelActivity>;
export const ModelTrial = v.object({
	task: text,
	evidence: v.picklist(TRIAL_EVIDENCE),
	criteria: v.pipe(v.array(text), v.minLength(1), v.maxLength(3)),
	timeLimitMin: v.nullish(PositiveInt),
});
export type ModelTrial = v.InferOutput<typeof ModelTrial>;
export const ModelMilestone = v.object({
	ref: v.nullish(v.string()),
	title: text,
	days: PositiveInt,
	activities: v.pipe(v.array(ModelActivity), v.minLength(1), v.maxLength(10)),
	trial: v.nullish(ModelTrial),
});
export type ModelMilestone = v.InferOutput<typeof ModelMilestone>;
export const ModelPlan = v.object({
	areas: v.array(
		v.object({ milestones: v.pipe(v.array(ModelMilestone), v.minLength(1), v.maxLength(30)) }),
	),
});
export type ModelPlan = v.InferOutput<typeof ModelPlan>;

// Upstream answers of the OpenAI-compatible providers, as far as they are read.
export const ChatCompletion = v.object({
	choices: v.pipe(
		v.array(v.object({ message: v.object({ content: v.string() }) })),
		v.minLength(1),
	),
	usage: v.optional(v.object({ prompt_tokens: v.number(), completion_tokens: v.number() })),
});
export const Transcription = v.object({ text: v.string() });
