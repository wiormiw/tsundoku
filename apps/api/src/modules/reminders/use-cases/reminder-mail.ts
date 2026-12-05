import type { ReminderKind, TodayView } from '@tsundoku/contracts';
import type { MailMessage } from '#src/infra/types.ts';

/**
 * The mail's subject and text, or undefined when there is nothing to say: a morning with nothing
 * due, an evening with everything done. `waiting` are goals whose retrospective needs a decision.
 */
export function reminderMail(
	kind: ReminderKind,
	today: TodayView,
	waiting: readonly string[],
): Pick<MailMessage, 'subject' | 'text'> | undefined {
	const blocks = today.goals.flatMap(({ title, activities }) => {
		const open = activities.filter((a) => !a.done);
		const lines = open.map(
			(a) =>
				`- ${a.name}: ${a.total} ${a.unit}${a.loggedToday > 0 ? ` (${a.loggedToday} done)` : ''}`,
		);
		return lines.length > 0 ? [`${title}\n${lines.join('\n')}`] : [];
	});
	if (kind === 'morning') {
		blocks.push(...waiting.map((title) => `${title}\nIts days are used up. Prolong it or end it.`));
	}
	if (blocks.length === 0) return undefined;
	const subject = kind === 'morning' ? "Today's floors" : 'Still open today';
	return { subject, text: blocks.join('\n\n') };
}
