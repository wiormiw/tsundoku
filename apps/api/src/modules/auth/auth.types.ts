import type { SqlTarget } from '@tsundoku/db';
import type { UpdateSettingsBody, UserView } from '@tsundoku/contracts';
import type { Logger } from '@tsundoku/lib/log';
import type { Auth } from '#src/infra/types.ts';

export interface AuthModuleDeps {
	auth: Pick<Auth, 'handler' | 'api'>;
	/** `asUser` runs on it and cancels through it; a `BunSqlDatabase` satisfies it. */
	database: SqlTarget;
	logger: Logger;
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
