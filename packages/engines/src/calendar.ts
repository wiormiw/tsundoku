/** The goal's local date for an instant (ISO text), in an IANA timezone. */
export function localDate(instant: string, timezone: string): Temporal.PlainDate {
	return Temporal.Instant.from(instant).toZonedDateTimeISO(timezone).toPlainDate();
}

/** Whether an instant is before `date` 00:00 in the timezone: the deadline for an offline mark. */
export function isBeforeLocalMidnight(
	instant: string,
	date: Temporal.PlainDate,
	timezone: string,
): boolean {
	const midnight = date.toZonedDateTime(timezone);
	return Temporal.Instant.compare(Temporal.Instant.from(instant), midnight.toInstant()) < 0;
}

/** `YYYY-MM`, the key of a calendar month. */
export function monthKey(date: Temporal.PlainDate): string {
	return `${String(date.year).padStart(4, '0')}-${String(date.month).padStart(2, '0')}`;
}

/** Offline plus skipped days a month allows: a third of its days, bounded by the goal's own cap. */
export function allowanceCap(date: Temporal.PlainDate, goalCap: number | undefined): number {
	const share = Math.floor(date.daysInMonth / 3);
	return goalCap === undefined ? share : Math.min(goalCap, share);
}

/** The part of a goal's carry the allowance reads. */
export interface AllowanceCarry {
	offlinePerMonthCap: number | null;
	monthUsage: ReadonlyArray<{ month: string; used: number }>;
}

/** Whether `date`'s month still has an offline or skipped day to give: the one test the fold applies when a day closes and when it previews today. */
export function hasAllowanceRoom(carry: AllowanceCarry, date: Temporal.PlainDate): boolean {
	const used = carry.monthUsage.find((m) => m.month === monthKey(date))?.used ?? 0;
	return used < allowanceCap(date, carry.offlinePerMonthCap ?? undefined);
}
