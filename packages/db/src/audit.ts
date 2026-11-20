import { audit } from './schema/audit.ts';
import type { AuditEntry, Tx } from './types.ts';

/** Appends one audit row. Runs on the caller's `asUser` transaction, so RLS checks the user. */
export async function recordAudit(tx: Tx, entry: AuditEntry): Promise<void> {
	await tx.insert(audit).values({
		id: Bun.randomUUIDv7(),
		userId: entry.userId,
		action: entry.action,
		ip: entry.ip ?? null,
		userAgent: entry.userAgent ?? null,
	});
}
