import { APIError } from 'better-auth/api';
import { untilAborted } from '@tsundoku/lib/abort';
import {
	ProviderNotConfigured,
	RedirectNotAllowed,
	UnexpectedError,
	type AppError,
} from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type {
	NativeDeps,
	StartGoogleSignInInput,
	StartGoogleSignInResult,
} from '#src/modules/auth/auth.types.ts';

/** How long the browser has to finish at Google; better-auth's own state cookie lasts 5 minutes. */
export const FLOW_TTL_S = 600;

/**
 * Opens a native sign-in: the redirect must be on the allowlist (checked before anything is
 * stored or sent), the flow is parked in Valkey under a fresh id, and better-auth supplies the
 * Google URL and its state cookie. Only the id travels, inside better-auth's callbackURL.
 */
export async function startGoogleSignIn(
	deps: NativeDeps,
	input: StartGoogleSignInInput,
	signal: AbortSignal,
): Promise<Result<StartGoogleSignInResult, AppError>> {
	const { query } = input;
	if (!deps.redirectUris.includes(query.redirect_uri)) return err(new RedirectNotAllowed());
	const id = Bun.randomUUIDv7();
	let response: Response;
	try {
		response = await untilAborted(
			deps.auth.api.signInSocial({
				body: {
					provider: 'google',
					callbackURL: `/auth/native/google/finish?flow=${id}`,
					disableRedirect: true,
				},
				asResponse: true,
			}),
			signal,
		);
	} catch (error) {
		// An unconfigured provider is a 404 from better-auth; anything else is not ours to guess.
		if (error instanceof APIError && error.statusCode === 404)
			return err(new ProviderNotConfigured());
		throw error;
	}
	if (response.status === 404) return err(new ProviderNotConfigured());
	if (!response.ok) return err(new UnexpectedError());
	const body: unknown = await response.json();
	const url = typeof body === 'object' && body !== null && 'url' in body ? body.url : undefined;
	if (typeof url !== 'string') return err(new UnexpectedError());
	await deps.authCodes.putFlow(
		id,
		{
			codeChallenge: query.code_challenge,
			redirectUri: query.redirect_uri,
			clientState: query.state,
		},
		FLOW_TTL_S,
		signal,
	);
	return ok({ location: url, cookies: response.headers.getSetCookie() });
}
