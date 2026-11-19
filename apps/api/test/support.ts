import { silentLogger } from '@tsundoku/lib/log';
import { Valkey } from '#src/infra/valkey.ts';

export const valkeyUrl = Bun.env['VALKEY_URL'] ?? 'redis://127.0.0.1:4679';

export const openValkey = (url = valkeyUrl) =>
	Valkey.create({ url, connectTimeoutMs: 1000, logger: silentLogger() });

/** Whether anything answers at the test URL; integration tests skip when nothing does. */
export async function isValkeyReachable(): Promise<boolean> {
	const probe = openValkey();
	try {
		await probe.start(AbortSignal.timeout(1500));
		return true;
	} catch {
		return false;
	} finally {
		await probe[Symbol.asyncDispose]();
	}
}
