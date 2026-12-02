import type * as v from 'valibot';
import { getDotPath } from 'valibot';
import { ValidationFailed } from '@tsundoku/lib/errors';

/**
 * The 400 for input a schema refused: which fields failed and why. With `redact` it names a
 * failing field but never quotes its message, since Valibot's messages can echo the rejected value
 * and some inputs (a PKCE verifier, a one-time code) must not come back in an error or reach a log.
 */
export function validationFailed(
	issues: readonly v.BaseIssue<unknown>[],
	redact: boolean,
): ValidationFailed {
	const details = issues.map((issue) => ({
		path: getDotPath(issue) ?? '',
		message: redact ? 'invalid' : issue.message,
	}));
	return new ValidationFailed(redact ? undefined : issues[0]?.message, {
		details: { issues: details },
	});
}
