import type { JobHandlers } from '#src/infra/types.ts';
import type { PlannerModuleDeps } from '#src/modules/planner/planner.types.ts';
import { writeDraft } from '#src/modules/planner/use-cases/write-draft.ts';

/** The durable jobs this module runs. */
export const plannerConsumer = (deps: PlannerModuleDeps): Pick<JobHandlers, 'plan.draft'> => ({
	'plan.draft': (payload, signal) => writeDraft(deps, payload, signal),
});
