import { untilAborted } from '@tsundoku/lib/abort';
import {
	RedirectNotAllowed,
	SignInFlowExpired,
	Unauthenticated,
	type AppError,
} from '@tsundoku/lib/errors';
import { err, ok, type Result } from '@tsundoku/lib/result';
import type {
	FinishGoogleSignInInput,
	FinishGoogleSignInResult,
	NativeDeps,
} from '#src/modules/auth/auth.types.ts';

export const CODE_TTL_S = 60;
const SESSION_COOKIE = 'better-auth.session_token';

/** The session cookie as the browser sent it (`name` may carry the `__Secure-` prefix). */
function sessionCookie(headers: Headers): { name: string; value: string } | undefined {
	for (const part of (headers.get('cookie') ?? '').split(';')) {
		const at = part.indexOf('=');
		if (at < 0) continue;
		const name = part.slice(0, at).trim();
		if (name !== SESSION_COOKIE && name !== `__Secure-${SESSION_COOKIE}`) continue;
		try {
			return { name, value: decodeURIComponent(part.slice(at + 1).trim()) };
		} catch {
			return undefined;
		}
	}
	return undefined;
}

/**
 * The browser is back from Google with better-auth's session cookie. The flow is taken (single
 * use), a code is stored for the native client, and the browser is sent to its redirect with it.
 * The session itself stays: it is the one the client will receive.
 */
export async function finishGoogleSignIn(
	deps: NativeDeps,
	input: FinishGoogleSignInInput,
	signal: AbortSignal,
): Promise<Result<FinishGoogleSignInResult, AppError>> {
	const flow = await deps.authCodes.takeFlow(input.flow, signal);
	if (!flow) return err(new SignInFlowExpired());
	// Stored by `start` after the same check; repeated in case the allowlist has since shrunk.
	if (!deps.redirectUris.includes(flow.redirectUri)) return err(new RedirectNotAllowed());
	const cookie = sessionCookie(input.headers);
	if (!cookie) return err(new Unauthenticated());
	const session = await untilAborted(deps.auth.api.getSession({ headers: input.headers }), signal);
	if (!session) return err(new Unauthenticated());
	const code = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
	await deps.authCodes.putCode(
		code,
		{ sessionToken: cookie.value, codeChallenge: flow.codeChallenge, userId: session.user.id },
		CODE_TTL_S,
		signal,
	);
	const location = new URL(flow.redirectUri);
	location.searchParams.set('code', code);
	location.searchParams.set('state', flow.clientState);
	const secure = cookie.name.startsWith('__Secure-') ? '; Secure' : '';
	return ok({
		location: location.toString(),
		cookies: [`${cookie.name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`],
	});
}
