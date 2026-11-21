import { describe, expect, test } from 'bun:test';
import * as v from 'valibot';
import { ACTIVITY_AMOUNT_MAX, Activity, Fact } from '@tsundoku/contracts';

const logged = (amount: unknown) => ({
	id: Bun.randomUUIDv7(),
	goalId: Bun.randomUUIDv7(),
	seq: '1',
	type: 'activity.logged',
	v: 1,
	occurredAt: '2026-11-21T10:00:00.000Z',
	receivedAt: '2026-11-21T10:00:00.000Z',
	data: { activityId: Bun.randomUUIDv7(), amount },
});

describe('an activity.logged amount', () => {
	test('accepts 0 and the bound', () => {
		for (const amount of [0, 12.5, ACTIVITY_AMOUNT_MAX]) {
			expect(v.safeParse(Fact, logged(amount)).success).toBe(true);
		}
	});

	test('rejects Infinity, NaN, a negative and anything above the bound', () => {
		// JSON text: 1e999 and 1e309 both parse to Infinity.
		for (const text of ['1e999', '1e309', '-1', String(ACTIVITY_AMOUNT_MAX + 1), '1e308']) {
			const amount: unknown = JSON.parse(text);
			expect(v.safeParse(Fact, logged(amount)).success).toBe(false);
		}
		expect(v.safeParse(Fact, logged(Number.NaN)).success).toBe(false);
	});
});

describe('a plan activity floor and stretch', () => {
	const activity = (floor: number, stretch: number) => ({
		id: Bun.randomUUIDv7(),
		name: 'P',
		unit: 'minutes',
		floor,
		stretch,
		cadence: { kind: 'daily' },
	});

	test('are bounded like a log', () => {
		expect(v.safeParse(Activity, activity(10, ACTIVITY_AMOUNT_MAX)).success).toBe(true);
		expect(v.safeParse(Activity, activity(10, ACTIVITY_AMOUNT_MAX + 1)).success).toBe(false);
		expect(v.safeParse(Activity, activity(1e308, 1e308)).success).toBe(false);
	});
});
