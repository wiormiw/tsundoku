import { expect, test } from 'bun:test';
import type { GoalStateView } from '@tsundoku/contracts';
import { foldGoal } from '#src/engine/index.ts';
import { expandFacts, loadScenario, rulesOf, scenarioFiles } from './support/scenarios.ts';

const nextDay = (date: string) => Temporal.PlainDate.from(date).add({ days: 1 }).toString();

let compared = 0;

for (const file of scenarioFiles) {
	const scenario = await loadScenario(file);
	test(`onDayClosed hands over the state a fold ending the next day gives: ${scenario.name}`, () => {
		const facts = expandFacts(scenario);
		const rules = rulesOf(scenario);
		const today = scenario.checks.map((c) => c.today).sort()[scenario.checks.length - 1]!;
		const seen: GoalStateView[] = [];
		const final = foldGoal({ facts, today, rules, onDayClosed: (view) => seen.push(view) });
		// The hook does not change the result.
		expect(final).toEqual(foldGoal({ facts, today, rules }));
		expect(seen.map((s) => s.carry.lastClosedDate)).toEqual(final.days.map((d) => d.date));
		for (const view of seen) {
			const closed = view.carry.lastClosedDate!;
			expect(view, `${scenario.name}: closed ${closed}`).toEqual(
				foldGoal({ facts, today: nextDay(closed), rules }),
			);
			compared++;
		}
	});
}

test('the views handed over are copies: later days do not rewrite earlier ones', async () => {
	const scenario = await loadScenario('debt-shortfall-then-payment.json');
	const seen: GoalStateView[] = [];
	foldGoal({
		facts: expandFacts(scenario),
		today: '2026-03-06',
		rules: rulesOf(scenario),
		onDayClosed: (view) => seen.push(view),
	});
	expect(seen.length).toBeGreaterThan(2);
	expect(seen[0]!.days).toHaveLength(1);
	expect(seen[0]!.carry.lastSeq).not.toBe(seen.at(-1)!.carry.lastSeq);
});

test('every scenario was compared', () => {
	expect(compared).toBeGreaterThan(50);
});
