import type { JobHandlers } from '#src/infra/types.ts';
import type { RemindersDeps } from '#src/modules/reminders/reminders.types.ts';
import { sendReminder } from '#src/modules/reminders/use-cases/send-reminder.ts';

/** The durable jobs this module runs; it has no routes. */
export const remindersConsumer = (deps: RemindersDeps): Pick<JobHandlers, 'reminder.send'> => ({
	'reminder.send': (payload, signal) => sendReminder(deps, payload, signal),
});
