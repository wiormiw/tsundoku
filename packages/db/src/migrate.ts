import { SQL } from 'bun';
import { drizzle } from 'drizzle-orm/bun-sql';
import { migrate } from 'drizzle-orm/bun-sql/migrator';
import { APP_ROLE } from './schema/rls.ts';
import type { MigrateOptions } from './types.ts';
export type { MigrateOptions } from './types.ts';

/**
 * Applies the migrations as the owner, then makes sure the login role named in `appUrl` exists,
 * belongs to `tsundoku_app` and has the URL's password. Safe to run any number of times.
 */
export async function migrateDatabase(options: MigrateOptions): Promise<void> {
	const { ownerUrl, appUrl, migrationsFolder, logger, signal } = options;
	const login = new URL(appUrl);
	const role = decodeURIComponent(login.username);
	const password = decodeURIComponent(login.password);
	if (!role || !password) throw new Error('the app database URL needs a user and a password');

	// One connection: DDL, and no pool to wind down.
	const sql = new SQL({ url: ownerUrl, max: 1, connectionTimeout: 5 });
	try {
		signal.throwIfAborted();
		const failed = await migrate(drizzle({ client: sql }), { migrationsFolder });
		if (failed) throw new Error(`migrations refused: ${failed.exitCode}`);
		logger.info('migrations applied');

		signal.throwIfAborted();
		const [found] = await sql`select 1 as present from pg_roles where rolname = ${role}`;
		// Postgres does the quoting: %I for names, %L for the password. `create role` takes no bind
		// parameters, so `format` builds the statement and it runs as text.
		const [text] = await sql`
			select
				format('create role %I login password %L', ${role}::text, ${password}::text) as create_role,
				format('alter role %I login password %L', ${role}::text, ${password}::text) as alter_role,
				format('grant %I to %I', ${APP_ROLE}::text, ${role}::text) as grant_group`;
		await sql.unsafe(found ? text.alter_role : text.create_role);
		// A no-op for a role that is already a member.
		await sql.unsafe(text.grant_group);
		logger.info({ role }, 'app login role ready');
	} finally {
		await sql.close();
	}
}
