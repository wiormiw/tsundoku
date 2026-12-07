import type { JobHandlers } from '#src/infra/types.ts';
import type { TrialsModuleDeps } from '#src/modules/trials/trials.types.ts';
import { gradeAttempt } from '#src/modules/trials/use-cases/grade-attempt.ts';
import { writeHint } from '#src/modules/trials/use-cases/write-hint.ts';
import { writeFollowups } from '#src/modules/trials/use-cases/write-followups.ts';

/** The durable jobs this module runs. */
export const trialsConsumer = (
	deps: TrialsModuleDeps,
): Pick<JobHandlers, 'trial.followups' | 'trial.grade' | 'help.hint'> => ({
	'trial.followups': (payload, signal) => writeFollowups(deps, payload, signal),
	'trial.grade': (payload, signal) => gradeAttempt(deps, payload, signal),
	'help.hint': (payload, signal) => writeHint(deps, payload, signal),
});
