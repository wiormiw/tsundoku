import { createLifecycle, type HealthResult } from '@tsundoku/lib/lifecycle';
import { captureLogger } from '@tsundoku/lib/testing';
import { createApp, type AppDeps } from '#src/app.ts';

type Checks = () => Promise<Record<string, HealthResult>>;

/** An app over a capturing logger, with healthy dependencies unless a test says otherwise. */
export function testApp(overrides: Partial<AppDeps> = {}) {
	const { logger, lines } = captureLogger();
	const lifecycle = createLifecycle(logger);
	lifecycle.markReady();
	const checks: Checks = async () => ({ database: { ok: true }, valkey: { ok: true } });
	const app = createApp({
		logger,
		lifecycle,
		checks,
		budgetMs: 5000,
		debugRoutes: true,
		...overrides,
	});
	return { app, lifecycle, lines, logger };
}
