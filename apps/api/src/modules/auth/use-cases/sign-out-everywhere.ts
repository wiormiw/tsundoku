import { asUser, recordAudit } from '@tsundoku/db';
import { untilAborted } from '@tsundoku/lib/abort';
import type { AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { AuthApiDeps, SignOutEverywhereInput } from '#src/modules/auth/auth.types.ts';
import { apiErrorProblem } from '#src/modules/auth/use-cases/translate-auth-error.ts';

/** Revokes every session of the caller, then records it. */
export async function signOutEverywhere(
	deps: AuthApiDeps,
	input: SignOutEverywhereInput,
	signal: AbortSignal,
): Promise<Result<void, AppError>> {
	const { userId, headers } = input;
	try {
		await untilAborted(deps.auth.api.revokeSessions({ headers }), signal);
	} catch (error) {
		const problem = apiErrorProblem(error);
		if (!problem) throw error;
		return err(problem);
	}
	return asUser(
		deps.database,
		{ userId, signal, operation: 'auth.sign_out_everywhere', logger: deps.logger },
		async (tx) => {
			await recordAudit(tx, {
				userId,
				action: 'sign_out_everywhere',
				userAgent: headers.get('user-agent') ?? undefined,
			});
			return ok(undefined);
		},
	);
}
