import { Hono, type Context } from 'hono';
import * as v from 'valibot';
import { DeleteAccountBody, MeView, SettingsView, UpdateSettingsBody } from '@tsundoku/contracts';
import { untilAborted } from '@tsundoku/lib/abort';
import { ValidationFailed } from '@tsundoku/lib/errors';
import type { AuthFailureBody, AuthModuleDeps } from '#src/modules/auth/auth.types.ts';
import { deleteAccount } from '#src/modules/auth/use-cases/delete-account.ts';
import { getMe } from '#src/modules/auth/use-cases/get-me.ts';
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
		.all('/auth/*', async (c) => {
			const response = await untilAborted(deps.auth.handler(c.req.raw), c.var.signal);
			// Redirects and successes go out as they are; only a failure is ours to reword.
			if (response.status < 400) return passThrough(c, response);
			const retryAfter = response.headers.get('retry-after');
			if (retryAfter) c.header('retry-after', retryAfter);
			return problemResponse(c, authProblem(response.status, await readFailure(response)));
		});
}
