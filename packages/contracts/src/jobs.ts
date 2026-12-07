import * as v from 'valibot';
import { IsoDate } from './facts.ts';
import { Uuid } from './primitives.ts';

export const REMINDER_KINDS = ['morning', 'evening'] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

/**
 * Durable jobs by type, each with what its payload holds: ids, never data, so a job always works on
 * what the database says now. A changed payload takes a new type name: old rows may be waiting.
 */
export const JOB_PAYLOADS = {
	/** Folds a goal as of today, warms its cached state, and tells the user's sockets. */
	'progress.recompute': v.object({ userId: Uuid, goalId: Uuid }),
	/** Writes the plan draft `draftId` of a goal with the AI. */
	'plan.draft': v.object({ userId: Uuid, goalId: Uuid, draftId: Uuid }),
	/** Writes the follow-up questions of a submitted trial attempt with the AI. */
	'trial.followups': v.object({ userId: Uuid, attemptId: Uuid }),
	/** Grades an answered trial attempt with the AI. */
	'trial.grade': v.object({ userId: Uuid, attemptId: Uuid }),
	/** Writes one hint for a stuck activity; the request itself waits in Valkey. */
	'help.hint': v.object({ userId: Uuid, requestId: Uuid }),
	/** Mails one reminder and books the next; without a slot it only books. */
	'reminder.send': v.object({
		userId: Uuid,
		slot: v.optional(v.object({ kind: v.picklist(REMINDER_KINDS), date: IsoDate })),
	}),
} as const;
export type JobType = keyof typeof JOB_PAYLOADS;
export type JobPayload<T extends JobType> = v.InferOutput<(typeof JOB_PAYLOADS)[T]>;
