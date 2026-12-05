import { asUser, enqueueJobs, goalsOf } from '@tsundoku/db';
import type { AppError } from '@tsundoku/lib/errors';
import { ok, type Result } from '@tsundoku/lib/result';
import type { RemindersDeps, SendReminderInput } from '#src/modules/reminders/reminders.types.ts';
import { findRecipient } from '#src/modules/reminders/repository/reminders.repository.ts';
import { reminderMail } from '#src/modules/reminders/use-cases/reminder-mail.ts';
import { nextSlot, slotOf } from '#src/modules/reminders/use-cases/reminder-slots.ts';

/**
 * Books the user's next reminder, then mails the one that is due. Booked first, so a mail that
 * cannot be sent does not end the chain. It ends when they have no open goal or want no mail; a
 * goal's nightly recompute starts it again.
 */
export async function sendReminder(
	deps: RemindersDeps,
	{ userId, slot }: SendReminderInput,
	signal: AbortSignal,
): Promise<Result<void, AppError>> {
	const now = deps.clock.now();
	const found = await asUser(
		deps.database,
		{ userId, signal, operation: 'reminders.send', logger: deps.logger },
		async (tx) => {
			const recipient = await findRecipient(tx, userId);
			const goals = await goalsOf(tx, userId);
			const waiting = goals.filter((g) => g.status === 'retrospective').map((g) => g.title);
			const open = waiting.length > 0 || goals.some((g) => g.status === 'running');
			if (!recipient?.emailVerified || !recipient.emailReminders || !open) return ok(undefined);
			const { kind, date, at } = nextSlot(now, recipient.timezone, deps.times);
			await enqueueJobs(tx, [
				{
					key: `reminder:${userId}`,
					type: 'reminder.send',
					payload: { userId, slot: { kind, date } },
					availableAt: new Date(at.epochMilliseconds),
				},
			]);
			return ok({ recipient, waiting });
		},
	);
	if (found.value === undefined || slot === undefined) return ok(undefined);
	const { recipient, waiting } = found.value;
	const { at } = slotOf(slot.kind, slot.date, recipient.timezone, deps.times);
	if (at.until(now).total('minutes') > deps.maxLateMin) return ok(undefined);

	const today = await deps.getToday(userId, signal);
	if (!today.ok) return today;
	const mail = reminderMail(slot.kind, today.value, waiting);
	if (mail !== undefined) {
		const idempotencyKey = `reminder/${userId}/${slot.kind}/${slot.date}`;
		await deps.mailer.send({ ...mail, to: recipient.email, idempotencyKey }, signal);
	}
	return ok(undefined);
}
