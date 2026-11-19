import type { Hono } from 'hono';
import type { AppEnv } from '#src/shared/http/app-env.ts';

/** What a feature module hands the app: a name, and the routes `createApp` mounts at the root. */
export interface Module {
	name: string;
	routes: Hono<AppEnv>;
}
