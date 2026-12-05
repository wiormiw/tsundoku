import { afterAll, describe, expect, test } from 'bun:test';
import { eq, sql } from 'drizzle-orm';
import { outbox } from '@tsundoku/db';
import type { TodayView } from '@tsundoku/contracts';
import { silentLogger } from '@tsundoku/lib/log';
import { ok } from '@tsundoku/lib/result';
import { mutableClock } from '@tsundoku/lib/time';
import type { MailMessage } from '#src/infra/types.ts';
import type { RemindersDeps } from '#src/modules/reminders/reminders.types.ts';
import { nextSlot } from '#src/modules/reminders/use-cases/reminder-slots.ts';
import { sendReminder } from '#src/modules/reminders/use-cases/send-reminder.ts';
import { defaults } from '../../support/env.ts';
import {
	app,
	createRunningGoal,
	live,
	makeUser,
	never,
	owner,
	removeUsers,
} from '../../support/progress-world.ts';

const times = { morning: defaults.REMINDER_MORNING, evening: defaults.REMINDER_EVENING };
const users: string[] = [];
afterAll(async () => {
	for (const id of users) await app.db.delete(outbox).where(eq(outbox.key, `reminder:${id}`));
	await removeUsers();
});

test('the next slot is the first one ahead, in the local day', () => {
	const at = (now: string) => {
		const { kind, date, at: due } = nextSlot(Temporal.Instant.from(now), 'Asia/Jakarta', times);
		return `${kind} ${date} ${due.toString()}`;
	};
	expect(at('2026-11-20T22:00:00Z')).toBe('morning 2026-11-21 2026-11-21T00:00:00Z');
	expect(at('2026-11-21T00:00:00Z')).toBe('evening 2026-11-21 2026-11-21T13:00:00Z');
	expect(at('2026-11-21T13:00:00Z')).toBe('morning 2026-11-22 2026-11-22T00:00:00Z');
});

const activity = (name: string, done: boolean) => ({
	activityId: Bun.randomUUIDv7(),
	floor: 10,
	debtDue: 0,
	total: 10,
	name,
	unit: 'minutes' as const,
	loggedToday: done ? 10 : 4,
	done,
});
const day = (...activities: TodayView['goals'][number]['activities']): TodayView => ({
	goals: [
		{
			goalId: Bun.randomUUIDv7(),
			title: 'Be good',
			date: '2026-11-21',
			offlineToday: false,
			activities,
		},
	],
});

/** A verified user with a running goal, at 07:00 in Jakarta, on 2026-11-21. */
async function world(today: TodayView) {
	const userId = await makeUser();
	users.push(userId);
	await owner.db.execute(sql`update "user" set email_verified = true where id = ${userId}`);
	await createRunningGoal(userId);
	const sent: MailMessage[] = [];
	const clock = mutableClock('2026-11-21T00:00:00Z');
	const deps: RemindersDeps = {
		database: app,
		logger: silentLogger(),
		clock,
		mailer: { send: async (message) => void sent.push(message) },
		getToday: async () => ok(today),
		times,
		maxLateMin: defaults.REMINDER_MAX_LATE_MIN,
	};
	const booked = async () =>
		(
			await app.db
				.select()
				.from(outbox)
				.where(eq(outbox.key, `reminder:${userId}`))
		)[0];
	const send = (kind?: 'morning' | 'evening') =>
		sendReminder(deps, { userId, ...(kind && { slot: { kind, date: '2026-11-21' } }) }, never);
	return { userId, deps, clock, sent, booked, send };
}

describe.skipIf(!live)('reminders', () => {
	test("the morning mail lists what is open and books the evening's", async () => {
		const w = await world(day(activity('Read', false), activity('Run', true)));
		await w.send('morning');
		expect(w.sent).toHaveLength(1);
		expect(w.sent[0]).toMatchObject({
			subject: "Today's floors",
			text: 'Be good\n- Read: 10 minutes (4 done)',
			idempotencyKey: `reminder/${w.userId}/morning/2026-11-21`,
		});
		expect(await w.booked()).toMatchObject({
			payload: { userId: w.userId, slot: { kind: 'evening', date: '2026-11-21' } },
			availableAt: new Date('2026-11-21T13:00:00Z'),
		});
	});

	test('no mail when all is done, when only booking, or hours late; the chain goes on', async () => {
		const w = await world(day(activity('Run', true)));
		await w.send('evening');
		await w.send();
		const late = await world(day(activity('Read', false)));
		late.clock.advance({ hours: 4 });
		await late.send('morning');
		expect([...w.sent, ...late.sent]).toEqual([]);
		expect(await w.booked()).toBeDefined();
		expect(await late.booked()).toBeDefined();
	});

	test('a mail that fails to send leaves the next one booked', async () => {
		const w = await world(day(activity('Read', false)));
		const down = { send: () => Promise.reject(new Error('down')) };
		const input = { userId: w.userId, slot: { kind: 'morning' as const, date: '2026-11-21' } };
		expect(sendReminder({ ...w.deps, mailer: down }, input, never)).rejects.toThrow('down');
		while ((await w.booked())?.payload === undefined) await Bun.sleep(5);
		expect(await w.booked()).toMatchObject({ payload: { slot: { kind: 'evening' } } });
	});

	test('someone who turned mail off gets none, and nothing is booked', async () => {
		const w = await world(day(activity('Read', false)));
		await owner.db.execute(
			sql`insert into user_settings (user_id, email_reminders) values (${w.userId}, false)
				on conflict (user_id) do update set email_reminders = false`,
		);
		await app.db.delete(outbox).where(eq(outbox.key, `reminder:${w.userId}`));
		await w.send('morning');
		expect(w.sent).toEqual([]);
		expect(await w.booked()).toBeUndefined();
	});
});
