import type { JobPayload, ReminderKind, TodayView } from '@tsundoku/contracts';
import type { AppError } from '@tsundoku/lib/errors';
import type { Result } from '@tsundoku/lib/result';
import type { Clock } from '@tsundoku/lib/time';
import type { Mailer } from '#src/infra/types.ts';
import type { UserDataDeps } from '#src/shared/db/types.ts';

export interface RemindersDeps extends UserDataDeps {
	clock: Clock;
	mailer: Mailer;
	/** What today asks of the user, as `GET /today` answers it. */
	getToday: (userId: string, signal: AbortSignal) => Promise<Result<TodayView, AppError>>;
	/** `REMINDER_MORNING` and `REMINDER_EVENING`, HH:MM in the user's timezone. */
	times: Readonly<Record<ReminderKind, string>>;
	/** `REMINDER_MAX_LATE_MIN`. */
	maxLateMin: number;
}

export type SendReminderInput = JobPayload<'reminder.send'>;

/** One reminder of one day. */
export interface Slot {
	kind: ReminderKind;
	date: string;
	at: Temporal.Instant;
}

/** Who to remind, and whether they want it. */
export interface Recipient {
	email: string;
	emailVerified: boolean;
	emailReminders: boolean;
	timezone: string;
}
