// Temporal.Instant is the time type everywhere; Date appears only at the driver edge.

export interface Clock {
	now(): Temporal.Instant;
}

/** A clock a test can move forward. */
export interface MutableClock extends Clock {
	advance(by: Temporal.DurationLike): void;
}

export const systemClock: Clock = { now: () => Temporal.Now.instant() };

/** A clock stopped at `iso`. For tests. */
export function fixedClock(iso: string): Clock {
	const instant = Temporal.Instant.from(iso);
	return { now: () => instant };
}

/** A clock a test can move forward. */
export function mutableClock(iso: string): MutableClock {
	let instant = Temporal.Instant.from(iso);
	return {
		now: () => instant,
		advance(by) {
			instant = instant.add(by);
		},
	};
}

export const toDate = (instant: Temporal.Instant): Date => new Date(instant.epochMilliseconds);

export const fromDate = (date: Date): Temporal.Instant =>
	Temporal.Instant.fromEpochMilliseconds(date.getTime());

/** `a < b`. Instants have no `<`: it compares object references and is always false. */
export const isBefore = (a: Temporal.Instant, b: Temporal.Instant): boolean =>
	Temporal.Instant.compare(a, b) < 0;

/** The local date of an instant (ISO text) in an IANA timezone: which day a goal counts it on. */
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
