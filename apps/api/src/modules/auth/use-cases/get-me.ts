import { asUser } from '@tsundoku/db';
import type { MeView } from '@tsundoku/contracts';
import { ok, type Result } from '@tsundoku/lib/result';
import type { AppError } from '@tsundoku/lib/errors';
import type { AuthUseCaseDeps, GetMeInput } from '#src/modules/auth/auth.types.ts';
import { ensureSettings, readSettings } from '#src/modules/auth/repository/auth.repository.ts';

/** The user and their settings, creating the settings row if sign-up's hook never did. */
export function getMe(
	deps: AuthUseCaseDeps,
	input: GetMeInput,
	signal: AbortSignal,
): Promise<Result<MeView, AppError>> {
	const { user } = input;
	return asUser(
		deps.database,
		{ userId: user.id, signal, operation: 'auth.get_me', logger: deps.logger },
		async (tx) => {
			await ensureSettings(tx, user.id);
			return ok({ user, settings: await readSettings(tx, user.id) });
		},
	);
}
