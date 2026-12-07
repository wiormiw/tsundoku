import {
	FIXED_CRITERIA,
	type CriterionResult,
	type Trial,
	type TrialResult,
} from '@tsundoku/contracts';

const MS_PER_MIN = 60_000;
const SELF_SCORE_LEAVES_OUT = 'follow-ups';

interface ScoreOptions {
	/** `TRIAL_PASS_MARK`. */
	passMark: number;
	overTime: boolean;
	/** What the grader says to practise; dropped on a pass. */
	practise: string[];
}

interface Timing {
	startedAt: Date;
	submittedAt: Date;
	rubric: Trial;
}

/**
 * The rubric an attempt is scored against: the fixed four, then the trial's own. A self-scored
 * attempt had no follow-up questions, so that criterion is left out.
 */
export function rubricCriteria(trial: Trial, selfScored: boolean): string[] {
	const fixed = FIXED_CRITERIA.filter((c) => !selfScored || c !== SELF_SCORE_LEAVES_OUT);
	return [...fixed, ...trial.criteria];
}

/** Passed takes the mark, no criterion at zero, and the time limit kept. */
export function scoreResult(criteria: CriterionResult[], options: ScoreOptions): TrialResult {
	const sum = criteria.reduce((total, c) => total + c.score, 0);
	const score = Math.round((100 * sum) / (2 * criteria.length));
	const passed =
		score >= options.passMark && criteria.every((c) => c.score > 0) && !options.overTime;
	return {
		criteria,
		score,
		passed,
		overTime: options.overTime,
		practise: passed ? [] : options.practise,
	};
}

/** Past the limit on the server's clock; an untimed trial never is. */
export function isOverTime({ startedAt, submittedAt, rubric }: Timing): boolean {
	if (rubric.timeLimitMin === undefined) return false;
	return submittedAt.getTime() - startedAt.getTime() > rubric.timeLimitMin * MS_PER_MIN;
}
