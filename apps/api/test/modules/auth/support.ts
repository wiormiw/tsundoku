import { BunSqlDatabase, schema, type Tx } from '@tsundoku/db';
import { withRollback } from '@tsundoku/db/testing';
import { silentLogger } from '@tsundoku/lib/log';
import type { AuthModuleDeps } from '#src/modules/auth/auth.types.ts';
import {
	appDatabaseUrl,
	isMigrated,
	isPostgresReachable,
	ownerDatabaseUrl,
} from '../../support/infra.ts';

export const live = (await isPostgresReachable()) && (await isMigrated(ownerDatabaseUrl));

/** The API's own role, so row-level security applies as in production. */
export const database = new BunSqlDatabase({
	url: appDatabaseUrl,
	poolMax: 2,
	idleTimeoutS: 5,
	connectTimeoutS: 2,
	closeTimeoutS: 2,
	slowQueryMs: 10_000,
	logger: silentLogger(),
});

/** A user row, which better-auth owns and the app role may write; no settings row. */
export async function insertUser(tx: Tx): Promise<string> {
	const id = Bun.randomUUIDv7();
	await tx.insert(schema.user).values({ id, name: 'T', email: `${id}@example.test` });
	return id;
}

/** Runs `work` on a rolled-back transaction, with the deps a use case takes over it. */
export function inRollback(
	work: (deps: Pick<AuthModuleDeps, 'database' | 'logger'>, tx: Tx) => Promise<void>,
): Promise<void> {
	return withRollback(database.db, (tx) =>
		work({ database: { db: tx, control: database.control }, logger: silentLogger() }, tx),
	);
}
