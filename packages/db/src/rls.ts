import { sql } from 'drizzle-orm';
import type { AppError } from '@tsundoku/lib/errors';
import { silentLogger } from '@tsundoku/lib/log';
import type { Result } from '@tsundoku/lib/result';
import { operationDuration } from './metrics.ts';
import { inTransaction } from './transaction.ts';
import type { AsUserOptions, Executor, Tx } from './types.ts';

/**
 * Runs `work` in a transaction whose `app.user_id` is the caller's, which row-level security reads.
 * An abort cancels the running statement server-side (`pg_cancel_backend` from `cancelVia`, since
 * Drizzle queries take no signal) and rejects with the signal's reason; the transaction then rolls
 * back. The listener is removed before the commit so a late cancel never lands on a later borrower
 * of the connection.
 */
export async function asUser<R extends Result<unknown, AppError>>(
	db: Executor,
	options: AsUserOptions,
	work: (tx: Tx) => Promise<R>,
): Promise<R> {
	const { userId, signal, operation } = options;
	signal.throwIfAborted();
	const cancelVia = options.cancelVia ?? db;
	const log = (options.logger ?? silentLogger()).child({ component: 'db' });
	const began = performance.now();
	try {
		return await inTransaction(
			db,
			async (tx) => {
				// The pid comes back with the setting, so a cancel can name this backend.
				const rows = await tx.execute<{ pid: number }>(
					sql`select set_config('app.user_id', ${userId}, true), pg_backend_pid() as pid`,
				);
				const pid = rows[0]?.pid;
				signal.throwIfAborted();
				const cancel = () => {
					Promise.resolve(cancelVia.execute(sql`select pg_cancel_backend(${pid})`)).catch(
						(error: unknown) => log.debug({ err: error }, 'cancel request failed'),
					);
				};
				signal.addEventListener('abort', cancel, { once: true });
				try {
					return await work(tx);
				} finally {
					signal.removeEventListener('abort', cancel);
				}
			},
			{ 'tsundoku.db.as_user': true, 'db.operation.name': operation },
		);
	} catch (error) {
		// The cancelled statement rejects with Postgres's 57014; the caller gave the real reason.
		if (signal.aborted) throw signal.reason;
		throw error;
	} finally {
		// Instruments are cheap to look up and the provider may be registered after import.
		operationDuration().record((performance.now() - began) / 1000, {
			'db.system.name': 'postgresql',
			'db.operation.name': operation,
		});
	}
}
