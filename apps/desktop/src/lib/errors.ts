import type { AppError } from './bindings.ts';

export type Answer<T> = { status: 'ok'; data: T } | { status: 'error'; error: AppError };

/** An `AppError` in plain words, with what to do about it where there is something. */
export function describe(error: AppError): string {
	switch (error.kind) {
		case 'signedOut':
			return 'You are signed out. Sign in again to continue';
		case 'offline':
			return 'The server cannot be reached. Logs and marks wait on this device';
		case 'cancelled':
			return 'Cancelled';
		case 'api':
			return error.detail || error.code;
		case 'unsyncedFacts':
			return `${error.count} changes are not on the server yet`;
		default:
			return error.message;
	}
}
