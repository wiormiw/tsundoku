import { eq } from 'drizzle-orm';
import { DEFAULT_TIMEZONE, schema, userSettings, type Tx } from '@tsundoku/db';
import type { Recipient } from '#src/modules/reminders/reminders.types.ts';

/** The user's address and mail settings (the column defaults without a settings row). */
export async function findRecipient(tx: Tx, userId: string): Promise<Recipient | undefined> {
	const { user } = schema;
	const [row] = await tx
		.select({
			email: user.email,
			emailVerified: user.emailVerified,
			emailReminders: userSettings.emailReminders,
			timezone: userSettings.timezone,
		})
		.from(user)
		.leftJoin(userSettings, eq(userSettings.userId, user.id))
		.where(eq(user.id, userId));
	return (
		row && {
			...row,
			emailReminders: row.emailReminders ?? true,
			timezone: row.timezone ?? DEFAULT_TIMEZONE,
		}
	);
}
