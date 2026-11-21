import { asUser, upsertDevice } from '@tsundoku/db';
import type { DeviceView } from '@tsundoku/contracts';
import { err, ok, type Result } from '@tsundoku/lib/result';
import { DeviceIdTaken, type AppError } from '@tsundoku/lib/errors';
import type { JournalModuleDeps, RegisterDeviceInput } from '#src/modules/journal/journal.types.ts';

/** Registers a device of the user, or renames it when the id is known: safe to repeat. */
export function registerDevice(
	deps: JournalModuleDeps,
	input: RegisterDeviceInput,
	signal: AbortSignal,
): Promise<Result<DeviceView, AppError>> {
	const { userId, body } = input;
	return asUser(
		deps.database,
		{ userId, signal, operation: 'journal.register_device', logger: deps.logger },
		async (tx) => {
			const row = await upsertDevice(tx, { userId, ...body });
			if (row === undefined) return err(new DeviceIdTaken());
			return ok({
				id: row.id,
				platform: row.platform,
				name: row.name,
				lastSeenAt: row.lastSeenAt.toISOString(),
			});
		},
	);
}
