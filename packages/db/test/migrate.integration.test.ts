import { afterAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { silentLogger } from '@tsundoku/lib/log';
import { migrateDatabase, type MigrateOptions } from '@tsundoku/db/migrate';
import { appUrl, isReachable, ownerUrl } from './support.ts';

const live = await isReachable();
const migrationsFolder = `${import.meta.dir}/../migrations`;

const options = (overrides: Partial<MigrateOptions> = {}): MigrateOptions => ({
	ownerUrl,
	appUrl,
	migrationsFolder,
	logger: silentLogger(),
	signal: AbortSignal.timeout(20_000),
	...overrides,
});

const owner = live ? new SQL({ url: ownerUrl, max: 1 }) : undefined;
afterAll(async () => {
	await owner?.close();
});

describe.skipIf(!live)('migrateDatabase', () => {
	test('runs twice, leaving the login role a plain member of tsundoku_app', async () => {
		await migrateDatabase(options());
		await migrateDatabase(options());
		const role = decodeURIComponent(new URL(appUrl).username);
		const [row] = await owner!`
			select rolsuper, rolbypassrls, pg_has_role(${role}, 'tsundoku_app', 'member') as member
			from pg_roles where rolname = ${role}`;
		expect(row).toEqual({ rolsuper: false, rolbypassrls: false, member: true });
	});

	test('the login role connects', async () => {
		const sql = new SQL({ url: appUrl, max: 1, connectionTimeout: 2 });
		try {
			const [row] = await sql`select current_user as u`;
			expect(row.u).toBe(decodeURIComponent(new URL(appUrl).username));
		} finally {
			await sql.close();
		}
	});

	test('a password with a quote survives the percent-encoded URL', async () => {
		const probe = new URL(appUrl);
		probe.username = 'tsundoku_quote_probe';
		probe.password = encodeURIComponent("it's");
		try {
			await migrateDatabase(options({ appUrl: probe.href }));
			const sql = new SQL({ url: probe.href, max: 1, connectionTimeout: 2 });
			try {
				const [row] = await sql`select current_user as u`;
				expect(row.u).toBe('tsundoku_quote_probe');
			} finally {
				await sql.close();
			}
		} finally {
			await owner!`drop role if exists tsundoku_quote_probe`;
		}
	});
});
