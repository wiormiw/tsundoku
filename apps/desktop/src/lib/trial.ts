// What the trial screens derive from an attempt and the record (contracts' `trials.ts`).
import type {
	Trial_Serialize,
	TrialAttemptView_Serialize,
	TrialMilestone_Serialize,
} from './bindings.ts';

export type Attempt = TrialAttemptView_Serialize;
export type RecordMilestone = TrialMilestone_Serialize;
export type Trial = Trial_Serialize;
export type TrialStatus = 'not_started' | 'ready' | 'open' | 'passed' | 'not_yet' | 'self_scored';
export type Step = 'brief' | 'explain' | 'waiting' | 'answer' | 'result' | 'failed';

/** The fixed four, with what each asks (contracts' `FIXED_CRITERIA`). */
export const FIXED_CRITERIA = [
	['correct', 'Nothing said or shown is wrong'],
	['complete', 'Covers what the task asks, nothing essential missing'],
	['limits', 'Knows where it breaks: edge cases, assumptions, when not to use it'],
	['follow-ups', "Answers the grader's follow-up questions soundly"],
] as const;

export const EVIDENCE_LABEL: Record<string, string> = {
	code: 'Code',
	figures: 'Your figures',
	text: 'A worked answer',
};

export const SCORE_LABEL = ['Not met', 'Partly', 'Met'] as const;

const OPEN = ['drafting', 'asking', 'answering', 'grading', 'grading_failed'];

/** Whole seconds left before `deadline`, never below 0; `undefined` when the trial is untimed. */
export function remainingSeconds(
	deadline: string | null | undefined,
	now: number,
): number | undefined {
	if (!deadline) return undefined;
	return Math.max(0, Math.floor((Date.parse(deadline) - now) / 1000));
}

/** "4:05" for 245 seconds. */
export function clock(seconds: number): string {
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** One milestone's standing: a pass anywhere counts, otherwise the newest attempt speaks. */
export function trialStatus(m: RecordMilestone): TrialStatus {
	const pass = m.attempts.find((a) => a.state === 'passed');
	if (pass) return pass.selfScored ? 'self_scored' : 'passed';
	const newest = m.attempts[0];
	if (!newest) return m.started ? 'ready' : 'not_started';
	return OPEN.includes(newest.state) ? 'open' : 'not_yet';
}

/** Which of the four steps an attempt is on. */
export function step(a: Attempt | undefined, _aiGrading: string): Step {
	switch (a?.state) {
		case undefined:
			return 'brief';
		case 'drafting':
			return 'explain';
		case 'answering':
			return 'answer';
		case 'grading_failed':
			return 'failed';
		case 'passed':
		case 'not_yet':
			return 'result';
		default:
			return 'waiting';
	}
}

/** What handing in the explanation does: the grader takes it, or the user scores it. */
export function afterExplain(aiGrading: string): 'submit' | 'self_score' {
	return aiGrading === 'available' ? 'submit' : 'self_score';
}

/** The criteria the user scores themselves: no follow-ups were asked. */
export function selfScoredCriteria(trial: Trial): string[] {
	return [...FIXED_CRITERIA.map(([c]) => c).filter((c) => c !== 'follow-ups'), ...trial.criteria];
}
