import { REMINDER_KINDS, type ReminderKind } from '@tsundoku/contracts';
import type { RemindersDeps, Slot } from '#src/modules/reminders/reminders.types.ts';

/** When a day's reminder is due where the user lives. */
export const slotOf = (
	kind: ReminderKind,
	date: string,
	timezone: string,
	times: RemindersDeps['times'],
): Slot => ({
	kind,
	date,
	at: Temporal.PlainDate.from(date)
		.toZonedDateTime({ timeZone: timezone, plainTime: Temporal.PlainTime.from(times[kind]) })
		.toInstant(),
});

/** The first reminder after `now`. */
export function nextSlot(
	now: Temporal.Instant,
	timezone: string,
	times: RemindersDeps['times'],
): Slot {
	const today = now.toZonedDateTimeISO(timezone).toPlainDate();
	return [today, today.add({ days: 1 })]
		.flatMap((day) => REMINDER_KINDS.map((k) => slotOf(k, day.toString(), timezone, times)))
		.filter((slot) => Temporal.Instant.compare(slot.at, now) > 0)
		.toSorted((a, b) => Temporal.Instant.compare(a.at, b.at))[0]!;
}
