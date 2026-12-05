import type { JobHandlers } from '#src/infra/types.ts';
import type { RecomputeDeps } from '#src/modules/progress/progress.types.ts';
import { recomputeGoal } from '#src/modules/progress/use-cases/recompute-goal.ts';

/** The durable jobs this module runs. */
export const progressConsumer = (deps: RecomputeDeps): Pick<JobHandlers, 'progress.recompute'> => ({
	'progress.recompute': (payload, signal) => recomputeGoal(deps, payload, signal),
});
