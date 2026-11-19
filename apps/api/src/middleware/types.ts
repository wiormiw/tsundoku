import type { Lifecycle } from '@tsundoku/lib/lifecycle';
import type { Logger } from '@tsundoku/lib/log';

export interface RequestContextOptions {
	budgetMs: number;
	logger: Logger;
	lifecycle: Lifecycle;
	service: string;
}

export interface RequestContext {
	requestId: string;
	traceId: string | undefined;
	logger: Logger;
}
