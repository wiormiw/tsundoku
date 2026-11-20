import type { SqlTarget } from '@tsundoku/db';
import type {
	NativeExchangeBody,
	NativeStartQuery,
	UpdateSettingsBody,
	UserView,
} from '@tsundoku/contracts';
import type { Logger } from '@tsundoku/lib/log';
import type { Auth, AuthCodeStore } from '#src/infra/types.ts';

export interface AuthModuleDeps {
	auth: Pick<Auth, 'handler' | 'api'>;
	/** `asUser` runs on it and cancels through it; a `BunSqlDatabase` satisfies it. */
	database: SqlTarget;
	logger: Logger;
	authCodes: AuthCodeStore;
	redirectUris: readonly string[];
}

/** What a use case takes from the module; better-auth is only for those that call it. */
export type AuthUseCaseDeps = Pick<AuthModuleDeps, 'database' | 'logger'>;
export type AuthApiDeps = Pick<AuthModuleDeps, 'database' | 'logger' | 'auth'>;

export interface GetMeInput {
	user: UserView;
}

export interface UpdateSettingsInput {
	userId: string;
	patch: UpdateSettingsBody;
}

/** The caller's request headers prove who they are to better-auth. */
export interface SignOutEverywhereInput {
	userId: string;
	headers: Headers;
}

export interface DeleteAccountInput {
	userId: string;
	headers: Headers;
	password?: string | undefined;
}

/** What better-auth's error answers carry; neither field is guaranteed. */
export interface AuthFailureBody {
	code?: unknown;
	message?: unknown;
}

/** What the native sign-in routes need beyond better-auth: the one-time store and the allowlist. */
export interface NativeDeps {
	auth: Pick<Auth, 'api'>;
	authCodes: AuthCodeStore;
	/** `NATIVE_REDIRECT_URIS`: a `redirect_uri` is accepted only if it equals one of these. */
	redirectUris: readonly string[];
}

export interface StartGoogleSignInInput {
	query: NativeStartQuery;
}

/** Where to send the browser, and the cookies better-auth set for the round trip to Google. */
export interface StartGoogleSignInResult {
	location: string;
	cookies: string[];
}

export interface FinishGoogleSignInInput {
	flow: string;
	/** The browser's request headers: its session cookie is how the session is found. */
	headers: Headers;
}

export interface FinishGoogleSignInResult {
	location: string;
	/** Set-Cookie values that drop the browser's session: the native client holds it now. */
	cookies: string[];
}

export interface ExchangeNativeCodeInput {
	body: NativeExchangeBody;
}
