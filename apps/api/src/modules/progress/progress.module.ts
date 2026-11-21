import type { Module } from '#src/bootstrap/types.ts';
import type { ProgressModuleDeps } from '#src/modules/progress/progress.types.ts';
import { progressRouter } from '#src/modules/progress/router/progress.router.ts';

export function createProgressModule(deps: ProgressModuleDeps): Module {
	return { name: 'progress', routes: progressRouter(deps) };
}
