import type { Env as HonoEnv } from 'hono';
import type { Logger } from '@tsundoku/lib/log';

/** What every request carries, set by middleware before any route runs. */
export interface AppEnv extends HonoEnv {
	Variables: {
		requestId: string;
		/** The server span's trace id; unset when the request is untraced. */
		traceId?: string;
		/** Aborts on client disconnect, the request deadline, or shutdown. */
		signal: AbortSignal;
		/** Carries the request id on every line. */
		logger: Logger;
	};
}
