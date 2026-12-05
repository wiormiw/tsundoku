import type { Module } from '#src/bootstrap/types.ts';
import type { PlannerModuleDeps } from '#src/modules/planner/planner.types.ts';
import { plannerRouter } from '#src/modules/planner/router/planner.router.ts';

export function createPlannerModule(deps: PlannerModuleDeps): Module {
	return { name: 'planner', routes: plannerRouter(deps) };
}
