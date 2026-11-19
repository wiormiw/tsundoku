import type { Logger } from '@tsundoku/lib/log';

export interface ValkeyOptions {
	url: string;
	connectTimeoutMs: number;
	logger: Logger;
}
