import { expect, test } from 'bun:test';
import * as v from 'valibot';
import { Fact, type GoalStateView } from '@tsundoku/contracts';
import { foldGoal, rulesKey } from '#src/engine/index.ts';
import { expandFacts, loadScenario, rulesOf, scenarioFiles } from './support/scenarios.ts';

const timezoneOf = (facts: readonly Fact[]): string => {
	const created = facts.find((f) => f.type === 'goal.created');
	if (created?.type !== 'goal.created') throw new Error('no goal.created');
	return created.data.timezone;
};

/** The facts a resume from the snapshot of day `closed` takes: everything from the next local day. */
function after(facts: readonly Fact[], closed: string): Fact[] {
	const from = Temporal.PlainDate.from(closed)
		.add({ days: 1 })
		.toZonedDateTime(timezoneOf(facts))
		.toInstant();
	return facts.filter(
		(f) => Temporal.Instant.compare(Temporal.Instant.from(f.occurredAt), from) >= 0,
	);
}

const nextDay = (date: string) => Temporal.PlainDate.from(date).add({ days: 1 }).toString();

let resumes = 0;
let scenariosRun = 0;

for (const file of scenarioFiles) {
	const scenario = await loadScenario(file);
	test(`resuming from any closed day equals the full fold: ${scenario.name}`, () => {
		const facts = expandFacts(scenario);
		const rules = rulesOf(scenario);
		const last = scenario.checks.map((c) => c.today).sort()[scenario.checks.length - 1]!;
		const closedDays = foldGoal({ facts, today: last, rules }).days.map((d) => d.date);
		scenariosRun++;
		for (const closed of closedDays) {
			const snapshot = foldGoal({ facts, today: nextDay(closed), rules });
			const frozen = JSON.stringify(snapshot);
			const rest = after(facts, closed);
			for (
				let today = nextDay(closed);
				Temporal.PlainDate.compare(today, last) <= 0;
				today = nextDay(today)
			) {
				const full = foldGoal({ facts, today, rules });
				const resumed = foldGoal({ snapshot, facts: rest, today, rules });
				expect(resumed, `${scenario.name}: resume from ${closed} to ${today}`).toEqual(full);
				resumes++;
			}
			expect(JSON.stringify(snapshot), 'the snapshot is not mutated').toBe(frozen);
		}
	});
}

test('the property covered every scenario and many resumes', () => {
	expect(scenariosRun).toBe(scenarioFiles.length);
	expect(resumes).toBeGreaterThan(500);
});

test('a late fact on a closed day is refused, and an earlier snapshot gives the right state', async () => {
	const scenario = await loadScenario('debt-shortfall-then-payment.json');
	const rules = rulesOf(scenario);
	const base = expandFacts(scenario);
	// Yesterday's (2026-03-03) log, synced the next morning with a seq above every other fact.
	const late = v.parse(Fact, {
		...base[3]!,
		id: '00000000-0000-4000-8000-0000000000ff',
		seq: '99',
		occurredAt: '2026-03-03T10:00:00Z',
		data: { activityId: '00000000-0000-4000-8000-0000000000b1', amount: 10 },
	});
	const facts = [...base, late];
	const today = '2026-03-05';
	const stale = foldGoal({ facts: base, today: '2026-03-04', rules });
	expect(stale.carry.lastClosedDate).toBe('2026-03-03');
	expect(() => foldGoal({ snapshot: stale, facts: [late], today, rules })).toThrow(
		/2026-03-03.*2026-03-03/,
	);

	const earlier = foldGoal({ facts: base, today: '2026-03-03', rules });
	expect(earlier.carry.lastClosedDate).toBe('2026-03-02');
	const resumed: GoalStateView = foldGoal({
		snapshot: earlier,
		facts: after(facts, '2026-03-02'),
		today,
		rules,
	});
	expect(resumed).toEqual(foldGoal({ facts, today, rules }));
	// The late log changes yesterday: 50 + 10 against a floor of 40 pays 20 of the 25 owed (5 left),
	// and 2026-03-04 has no log (skipped, 50 owed).
	expect(resumed.debt.map((d) => d.amount)).toEqual([5, 50]);
});

test('a snapshot records its rules, and resuming under other rules is refused', async () => {
	const scenario = await loadScenario('debt-shortfall-then-payment.json');
	const rules = rulesOf(scenario);
	const facts = expandFacts(scenario);
	const snapshot = foldGoal({ facts, today: '2026-03-03', rules });
	expect(snapshot.carry.rulesKey).toBe(rulesKey(rules));
	expect(rulesKey({ ...rules, baseMultiplier: rules.baseMultiplier + 0.05 })).not.toBe(
		rulesKey(rules),
	);
	expect(() =>
		foldGoal({
			snapshot,
			facts: after(facts, '2026-03-02'),
			today: '2026-03-05',
			rules: { ...rules, escalationStep: 0.2 },
		}),
	).toThrow('other rules');
});
