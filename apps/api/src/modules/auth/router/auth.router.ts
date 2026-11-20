import { Hono, type Context } from 'hono';
import * as v from 'valibot';
import {
	DeleteAccountBody,
	MeView,
	NativeExchangeBody,
	NativeFinishQuery,
	NativeStartQuery,
	SessionTokenView,
	SettingsView,
	UpdateSettingsBody,
} from '@tsundoku/contracts';
import { untilAborted } from '@tsundoku/lib/abort';
import { ValidationFailed } from '@tsundoku/lib/errors';
import type { AuthFailureBody, AuthModuleDeps } from '#src/modules/auth/auth.types.ts';
import { deleteAccount } from '#src/modules/auth/use-cases/delete-account.ts';
import { exchangeNativeCode } from '#src/modules/auth/use-cases/exchange-native-code.ts';
import { finishGoogleSignIn } from '#src/modules/auth/use-cases/finish-google-sign-in.ts';
import { getMe } from '#src/modules/auth/use-cases/get-me.ts';
import { startGoogleSignIn } from '#src/modules/auth/use-cases/start-google-sign-in.ts';
import { signOutEverywhere } from '#src/modules/auth/use-cases/sign-out-everywhere.ts';
import { authProblem } from '#src/modules/auth/use-cases/translate-auth-error.ts';
import { updateSettings } from '#src/modules/auth/use-cases/update-settings.ts';
import { problemResponse } from '#src/shared/http/problem.ts';
import { noContent, passThrough, respond } from '#src/shared/http/reply.ts';
import { requireUser } from '#src/shared/http/session.ts';
import type { AppEnv } from '#src/shared/http/types.ts';

/** The body as `schema` reads it. An empty body is `{}`, so a field that is optional may be left out. */
async function readBody<S extends v.GenericSchema>(
	c: Context<AppEnv>,
	schema: S,
	allowEmpty: boolean,
): Promise<v.InferOutput<S>> {
	const text = await c.req.text();
	let json: unknown;
	try {
		json = text === '' && allowEmpty ? {} : JSON.parse(text);
	} catch {
		throw new ValidationFailed('The request body is not valid JSON.');
	}
	const parsed = v.safeParse(schema, json);
	if (!parsed.success) {
		throw new ValidationFailed(parsed.issues[0]?.message ?? 'Invalid request.', {
			details: {
				issues: parsed.issues.map((issue) => ({
					path: v.getDotPath(issue) ?? '',
					message: issue.message,
				})),
			},
		});
	}
	return parsed.output;
}

/**
 * Input to a native route, checked without echoing it: a failing field is named, never quoted,
 * because the values here (challenge, verifier, code) must not come back in an error or a log.
 */
function readNative<S extends v.GenericSchema>(schema: S, input: unknown): v.InferOutput<S> {
	const parsed = v.safeParse(schema, input);
	if (parsed.success) return parsed.output;
	throw new ValidationFailed('Invalid request.', {
		details: {
			issues: parsed.issues.map((issue) => ({
				path: v.getDotPath(issue) ?? '',
				message: 'invalid',
			})),
		},
	});
}

/** A body that is JSON gives its `{ code, message }`; anything else gives nothing to read. */
async function readFailure(response: Response): Promise<AuthFailureBody> {
	if (!response.headers.get('content-type')?.includes('json')) return {};
	try {
		const body: unknown = await response.json();
		return typeof body === 'object' && body !== null ? body : {};
	} catch {
		return {};
	}
}

/**
 * `/me` is ours; better-auth's routes sit behind `/auth/*` with its error answers rewritten as
 * problem+json. The catch-all is last: routes of ours under `/auth/` (the native ones) must be
 * registered before it, or it answers them.
 */
export function authRouter(deps: AuthModuleDeps) {
	const useCaseDeps = { database: deps.database, logger: deps.logger };
	const apiDeps = { ...useCaseDeps, auth: deps.auth };
	const nativeDeps = {
		auth: deps.auth,
		authCodes: deps.authCodes,
		redirectUris: deps.redirectUris,
	};
	return new Hono<AppEnv>()
		.get('/me', async (c) => {
			const { user } = requireUser(c);
			return respond(c, await getMe(useCaseDeps, { user }, c.var.signal), MeView);
		})
		.patch('/me/settings', async (c) => {
			const { user } = requireUser(c);
			const patch = await readBody(c, UpdateSettingsBody, false);
			return respond(
				c,
				await updateSettings(useCaseDeps, { userId: user.id, patch }, c.var.signal),
				SettingsView,
			);
		})
		.delete('/me/sessions', async (c) => {
			const { user } = requireUser(c);
			const result = await signOutEverywhere(
				apiDeps,
				{ userId: user.id, headers: c.req.raw.headers },
				c.var.signal,
			);
			return result.ok ? noContent(c) : problemResponse(c, result.error);
		})
		.delete('/me', async (c) => {
			const { user } = requireUser(c);
			const { password } = await readBody(c, DeleteAccountBody, true);
			const result = await deleteAccount(
				apiDeps,
				{ userId: user.id, headers: c.req.raw.headers, password },
				c.var.signal,
			);
			return result.ok ? noContent(c) : problemResponse(c, result.error);
		})
		.get('/auth/native/google/start', async (c) => {
			const query = readNative(NativeStartQuery, c.req.query());
			const result = await startGoogleSignIn(nativeDeps, { query }, c.var.signal);
			if (!result.ok) return problemResponse(c, result.error);
			// The state cookie must reach the browser or better-auth refuses the callback.
			for (const cookie of result.value.cookies) c.header('set-cookie', cookie, { append: true });
			c.header('cache-control', 'no-store');
			return c.redirect(result.value.location, 302);
		})
		.get('/auth/native/google/finish', async (c) => {
			const { flow } = readNative(NativeFinishQuery, c.req.query());
			const result = await finishGoogleSignIn(
				nativeDeps,
				{ flow, headers: c.req.raw.headers },
				c.var.signal,
			);
			if (!result.ok) return problemResponse(c, result.error);
			for (const cookie of result.value.cookies) c.header('set-cookie', cookie, { append: true });
			// The code is in the URL: keep it out of caches and Referer headers.
			c.header('cache-control', 'no-store');
			c.header('referrer-policy', 'no-referrer');
			return c.redirect(result.value.location, 302);
		})
		.post('/auth/native/exchange', async (c) => {
			const text = await c.req.text();
			let json: unknown;
			try {
				json = JSON.parse(text);
			} catch {
				throw new ValidationFailed('The request body is not valid JSON.');
			}
			const body = readNative(NativeExchangeBody, json);
			c.header('cache-control', 'no-store');
			return respond(
				c,
				await exchangeNativeCode(nativeDeps, { body }, c.var.signal),
				SessionTokenView,
			);
		})
		.all('/auth/*', async (c) => {
			const response = await untilAborted(deps.auth.handler(c.req.raw), c.var.signal);
			// Redirects and successes go out as they are; only a failure is ours to reword.
			if (response.status < 400) return passThrough(c, response);
			const retryAfter = response.headers.get('retry-after');
			if (retryAfter) c.header('retry-after', retryAfter);
			return problemResponse(c, authProblem(response.status, await readFailure(response)));
		});
}
