import type {
	Followup,
	Trial,
	TrialAttemptView,
	TrialEvidence,
	TrialResult,
} from '@tsundoku/contracts';
import type { AttemptRow } from '#src/modules/trials/trials.types.ts';

const MS_PER_MIN = 60_000;

/** An attempt as the client sees it; a timed one carries its deadline. */
export function attemptView(row: AttemptRow): TrialAttemptView {
	const rubric = row.rubric as Trial;
	return {
		id: row.id,
		goalId: row.goalId,
		milestoneId: row.milestoneId,
		state: row.state,
		rubric,
		explanation: row.explanation,
		...(row.evidence == null ? {} : { evidence: row.evidence as TrialEvidence }),
		followups: (row.followups as Followup[] | null) ?? [],
		...(row.result == null ? {} : { result: row.result as TrialResult }),
		selfScored: row.selfScored,
		...(row.provider == null ? {} : { provider: row.provider }),
		startedAt: row.startedAt.toISOString(),
		...(row.submittedAt == null ? {} : { submittedAt: row.submittedAt.toISOString() }),
		...(rubric.timeLimitMin === undefined
			? {}
			: {
					deadline: new Date(
						row.startedAt.getTime() + rubric.timeLimitMin * MS_PER_MIN,
					).toISOString(),
				}),
	};
}
