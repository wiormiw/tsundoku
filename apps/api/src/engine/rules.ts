/** The domain tunables of the engine; the API reads each from config, defaulting to `DEFAULT_RULES`. */
export interface Rules {
	/** Starting debt multiplier of an area (and what it returns to when its debt is paid). */
	baseMultiplier: number;
	/** Active days a debt item has before it is flagged overdue. */
	dueWindowDays: number;
	/** A day never requires more than this share of a floor (floor plus debt). */
	dailyCapRatio: number;
	/** Added to an area's multiplier when it creates new debt on consecutive days. */
	escalationStep: number;
	multiplierMax: number;
	/** Self-tuning keeps an area's base within [baseMin, baseMax]. */
	baseMin: number;
	baseMax: number;
	tuneStep: number;
	/** Bankruptcy when outstanding debt exceeds this many times the area's total daily floor. */
	bankruptcyFloorRatio: number;
	/** What the area's floors are multiplied by on each bankruptcy. */
	bankruptcyReplanScale: number;
}

export const DEFAULT_RULES: Readonly<Rules> = {
	baseMultiplier: 1.25,
	dueWindowDays: 2,
	dailyCapRatio: 1.5,
	escalationStep: 0.1,
	multiplierMax: 2.0,
	baseMin: 1.1,
	baseMax: 1.75,
	tuneStep: 0.05,
	bankruptcyFloorRatio: 3,
	bankruptcyReplanScale: 0.8,
};

/**
 * The rules' values as text, in a fixed key order: a snapshot stores it so a fold can tell it was
 * computed under other rules. No hash: the string is short and a collision cannot happen.
 */
export function rulesKey(rules: Readonly<Rules>): string {
	return Object.keys(rules)
		.sort()
		.map((key) => `${key}=${rules[key as keyof Rules]}`)
		.join(';');
}
