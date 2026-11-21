import type { Module } from '#src/bootstrap/types.ts';
import type { GoalsModuleDeps } from '#src/modules/goals/goals.types.ts';
import { goalsRouter } from '#src/modules/goals/router/goals.router.ts';

export function createGoalsModule(deps: GoalsModuleDeps): Module {
	return { name: 'goals', routes: goalsRouter(deps) };
}
