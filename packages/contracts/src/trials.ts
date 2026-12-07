/** An attempt's life: drafting, then the AI asks, the user answers, the AI grades. */
export const TRIAL_ATTEMPT_STATES = [
	'drafting',
	'asking',
	'answering',
	'grading',
	'passed',
	'not_yet',
	'grading_failed',
] as const;
export type TrialAttemptState = (typeof TRIAL_ATTEMPT_STATES)[number];

/** Still open: starting the milestone's trial again comes back to it. */
export const OPEN_ATTEMPT_STATES = [
	'drafting',
	'asking',
	'answering',
	'grading',
	'grading_failed',
] as const satisfies readonly TrialAttemptState[];
