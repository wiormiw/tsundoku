import type { Module } from '#src/bootstrap/types.ts';
import type { TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';
import { trialsRouter } from '#src/modules/trials/router/trials.router.ts';

export function createTrialsModule(deps: TrialsModuleDeps): Module {
	return { name: 'trials', routes: trialsRouter(deps) };
}
