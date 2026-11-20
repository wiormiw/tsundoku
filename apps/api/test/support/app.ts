import { Lifecycle } from '@tsundoku/lib/lifecycle';
import { captureLogger } from '@tsundoku/lib/testing';
import { createApp } from '#src/bootstrap/app.ts';
import type { Authenticate } from '#src/shared/http/types.ts';
import type { AppDeps } from '#src/bootstrap/types.ts';
import { createHealthModule } from '#src/modules/health/health.module.ts';
import type { ReadinessChecks } from '#src/modules/health/health.types.ts';

type TestAppDeps = Omit<AppDeps, 'modules' | 'authenticate'> & { authenticate: Authenticate } & {
	checks: ReadinessChecks;
};

/** An app over a capturing logger, with healthy dependencies unless a test says otherwise. */
export function testApp(overrides: Partial<TestAppDeps> = {}) {
	const { logger, lines } = captureLogger();
	const lifecycle = new Lifecycle(logger);
	lifecycle.markReady();
	const deps: TestAppDeps = {
		logger,
		lifecycle,
		checks: async () => ({ database: { ok: true }, valkey: { ok: true } }),
		budgetMs: 5000,
		debugRoutes: true,
		authenticate: async () => undefined,
		...overrides,
	};
	const app = createApp({
		logger: deps.logger,
		lifecycle: deps.lifecycle,
		modules: [
			createHealthModule({
				lifecycle: deps.lifecycle,
				logger: deps.logger,
				checks: deps.checks,
				budgetMs: deps.budgetMs,
			}),
		],
		authenticate: deps.authenticate,
		budgetMs: deps.budgetMs,
		debugRoutes: deps.debugRoutes,
	});
	// The lifecycle and logger the app actually uses, which a test may have overridden.
	return { app, lifecycle: deps.lifecycle, lines, logger: deps.logger };
}
