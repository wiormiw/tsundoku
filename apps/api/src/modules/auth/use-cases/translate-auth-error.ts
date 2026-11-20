import { APIError } from 'better-auth/api';
import {
	Forbidden,
	RateLimited,
	RouteNotFound,
	Unauthenticated,
	UnexpectedError,
	ValidationFailed,
	type AppError,
} from '@tsundoku/lib/errors';
import type { AuthFailureBody } from '#src/modules/auth/auth.types.ts';

/**
 * better-auth's failure as ours: its `code` rides along as `details.reason` (a stable, client-safe
 * identifier), its message only where it is the user's to read. Both the catch-all's non-2xx answers
 * and the `APIError`s thrown by `auth.api.*` come through here, so the wire has one error format.
 */
export function authProblem(status: number, body: AuthFailureBody): AppError {
	const { code, message } = body;
	const text = typeof message === 'string' && message !== '' ? message : undefined;
	const options = typeof code === 'string' ? { details: { reason: code } } : undefined;
	switch (status) {
		case 400:
		case 422:
			return new ValidationFailed(text, options);
		case 401:
			return new Unauthenticated(undefined, options);
		case 403:
			return new Forbidden(undefined, options);
		case 429:
			return new RateLimited(undefined, options);
		case 404:
			return new RouteNotFound(undefined, options);
		default:
			return new UnexpectedError(undefined, options);
	}
}

/** The problem for something `auth.api.*` threw, or undefined when it is not better-auth's. */
export function apiErrorProblem(error: unknown): AppError | undefined {
	if (!(error instanceof APIError)) return undefined;
	return authProblem(error.statusCode, error.body ?? {});
}
