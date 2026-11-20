import { untilAborted } from '@tsundoku/lib/abort';
import type { AppError } from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type { AuthApiDeps, DeleteAccountInput } from '#src/modules/auth/auth.types.ts';
import { apiErrorProblem } from '#src/modules/auth/use-cases/translate-auth-error.ts';

/**
 * Deletes the account through better-auth, which checks the password; its `beforeDelete` hook
 * rewrites the audit trail and the foreign keys cascade the rest.
 */
export async function deleteAccount(
	deps: AuthApiDeps,
	input: DeleteAccountInput,
	signal: AbortSignal,
): Promise<Result<void, AppError>> {
	const { headers, password } = input;
	try {
		await untilAborted(
			deps.auth.api.deleteUser({ body: password === undefined ? {} : { password }, headers }),
			signal,
		);
	} catch (error) {
		const problem = apiErrorProblem(error);
		if (!problem) throw error;
		return err(problem);
	}
	return ok(undefined);
}
