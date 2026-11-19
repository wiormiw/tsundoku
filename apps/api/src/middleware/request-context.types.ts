import type { HttpDeps } from '#src/shared/http/types.ts';

export interface RequestContextOptions extends HttpDeps {
	/** The service name on the server span. */
	service: string;
}
