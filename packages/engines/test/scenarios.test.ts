import { expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import * as v from 'valibot';
import {
	type Expectation,
	Fact,
	FoldScenario,
	type GoalStateView,
	GoalStateView as GoalStateViewSchema,
} from '@tsundoku/contracts';
import { DEFAULT_RULES, foldGoal, type Rules } from '@tsundoku/engines';

// The JSON files are the source of truth; this file only runs them. Each scenario is a `test`.
const dir = new URL('../scenarios/', import.meta.url);
const files = readdirSync(dir)
	.filter((file) => file.endsWith('.json'))
	.sort();

const GOAL_ID = '00000000-0000-4000-8000-00000000f001';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function expandFacts(scenario: FoldScenario): Fact[] {
	return scenario.facts.map((fact, index) =>
		v.parse(Fact, {
			id: uuid(index + 1),
			goalId: GOAL_ID,
			seq: fact.seq ?? String(index + 1),
			type: fact.type,
			v: 1,
			occurredAt: fact.occurredAt,
			receivedAt: fact.occurredAt,
			data: fact.data,
		}),
	);
}

function rulesOf(scenario: FoldScenario): Rules {
	const overrides = scenario.rules ?? {};
	for (const key of Object.keys(overrides)) {
		if (!(key in DEFAULT_RULES)) throw new Error(`${scenario.name}: unknown rule ${key}`);
	}
	return { ...DEFAULT_RULES, ...overrides };
}

/** Whether `expected` (a subset) holds in `actual`: a key present in `expected` must be equal. */
function subsetDiff(label: string, expected: object, actual: object): string[] {
	const diffs: string[] = [];
	for (const [key, want] of Object.entries(expected)) {
		const got = (actual as Record<string, unknown>)[key];
		if (got !== want) diffs.push(`${label}.${key}: want ${String(want)}, got ${String(got)}`);
	}
	return diffs;
}

function mismatches(expectation: Expectation, view: GoalStateView): string[] {
	const diffs: string[] = [];
	const scalars = ['phase', 'endDate', 'activeDaysUsed', 'activeDaysTotal'] as const;
	for (const key of scalars) {
		const want = expectation[key];
		if (want !== undefined && view[key] !== want) {
			diffs.push(`${key}: want ${want}, got ${view[key]}`);
		}
	}
	const keyed = [
		['days', 'date', view.days],
		['required', 'activityId', view.required],
		['allowance', 'month', view.allowance],
		['areas', 'areaId', view.areas],
	] as const;
	for (const [name, key, actual] of keyed) {
		for (const want of expectation[name] ?? []) {
			const id = (want as Record<string, string>)[key];
			const got = (actual as readonly Record<string, unknown>[]).find((e) => e[key] === id);
			if (got === undefined) diffs.push(`${name}[${id}]: missing`);
			else diffs.push(...subsetDiff(`${name}[${id}]`, want, got));
		}
	}
	if (expectation.daysCount !== undefined && view.days.length !== expectation.daysCount) {
		diffs.push(`daysCount: want ${expectation.daysCount}, got ${view.days.length}`);
	}
	if (expectation.requiredExactly !== undefined) {
		const want = expectation.requiredExactly as unknown as readonly { activityId: string }[];
		if (want.length !== view.required.length) {
			diffs.push(`requiredExactly: want ${want.length} entries, got ${view.required.length}`);
		}
		for (const entry of want) {
			const got = view.required.find((r) => r.activityId === entry.activityId);
			if (got === undefined) diffs.push(`requiredExactly[${entry.activityId}]: missing`);
			else diffs.push(...subsetDiff(`requiredExactly[${entry.activityId}]`, entry, got));
		}
	}
	if (expectation.debtExactly !== undefined) {
		const want = expectation.debtExactly;
		if (want.length !== view.debt.length) {
			diffs.push(`debtExactly: want ${want.length} items, got ${view.debt.length}`);
		}
		want.forEach((item, i) => {
			const got = view.debt[i];
			if (got !== undefined) diffs.push(...subsetDiff(`debtExactly[${i}]`, item, got));
		});
	}
	for (const date of expectation.absentDays ?? []) {
		if (view.days.some((d) => d.date === date)) diffs.push(`days[${date}]: should be absent`);
	}
	return diffs;
}

test('there are scenarios', () => {
	expect(files.length).toBeGreaterThan(0);
});

for (const file of files) {
	const scenario = v.parse(FoldScenario, await Bun.file(new URL(file, dir)).json());
	test(scenario.name, () => {
		expect(file).toBe(`${scenario.name}.json`);
		const facts = expandFacts(scenario);
		const rules = rulesOf(scenario);
		for (const check of scenario.checks) {
			const view = foldGoal({ facts, today: check.today, rules });
			expect(
				v.safeParse(GoalStateViewSchema, view).issues,
				`${check.today} view shape`,
			).toBeUndefined();
			expect(mismatches(check.expect, view), `today ${check.today}`).toEqual([]);
		}
	});
}
