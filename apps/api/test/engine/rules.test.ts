import { expect, test } from 'bun:test';
import { DEFAULT_RULES } from '#src/engine/index.ts';

test('DEFAULT_RULES holds the spec values exactly', () => {
	expect(DEFAULT_RULES).toEqual({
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
	});
});
