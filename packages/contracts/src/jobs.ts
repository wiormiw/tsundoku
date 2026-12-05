import * as v from 'valibot';
import { Uuid } from './primitives.ts';

/**
 * Durable jobs by type, each with what its payload holds: ids, never data, so a job always works on
 * what the database says now. A changed payload takes a new type name: old rows may be waiting.
 */
export const JOB_PAYLOADS = {
	/** Folds a goal as of today, warms its cached state, and tells the user's sockets. */
	'progress.recompute': v.object({ userId: Uuid, goalId: Uuid }),
	/** Writes the plan draft `draftId` of a goal with the AI. */
	'plan.draft': v.object({ userId: Uuid, goalId: Uuid, draftId: Uuid }),
} as const;
export type JobType = keyof typeof JOB_PAYLOADS;
export type JobPayload<T extends JobType> = v.InferOutput<(typeof JOB_PAYLOADS)[T]>;
