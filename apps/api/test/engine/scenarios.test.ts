// The scenario tables through the built library, as a worker folds: the .NET tests check the
// engine against the same tables, and this checks the bridge (JSON both ways, the wire shape).
import { expect, test } from 'bun:test';
import * as v from 'valibot';
import {
	type Expectation,
	type GoalStateView,
	GoalStateView as GoalStateViewSchema,
} from '@tsundoku/contracts';
import { engine } from '../support/engine.ts';
import { expandFacts, loadScenario, scenarioFiles } from './support/scenarios.ts';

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
	const scalars = [
		'offlineToday',
		'phase',
		'endDate',
		'activeDaysUsed',
		'activeDaysTotal',
	] as const;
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
	if (expectation.bankruptcies !== undefined) {
		const show = (list: readonly { areaId: string; date: string }[]) =>
			list.map((b) => `${b.areaId}@${b.date}`).join(',');
		if (show(expectation.bankruptcies) !== show(view.bankruptcies)) {
			diffs.push(
				`bankruptcies: want [${show(expectation.bankruptcies)}], got [${show(view.bankruptcies)}]`,
			);
		}
	}
	if (expectation.markedOffline !== undefined) {
		if (expectation.markedOffline.join(',') !== view.markedOffline.join(',')) {
			diffs.push(
				`markedOffline: want [${expectation.markedOffline.join(',')}], got [${view.markedOffline.join(',')}]`,
			);
		}
	}
	for (const date of expectation.absentDays ?? []) {
		if (view.days.some((d) => d.date === date)) diffs.push(`days[${date}]: should be absent`);
	}
	return diffs;
}

test('there are scenarios', () => {
	expect(scenarioFiles.length).toBeGreaterThan(0);
});

for (const file of scenarioFiles) {
	const scenario = await loadScenario(file);
	test(scenario.name, () => {
		expect(file).toBe(`${scenario.name}.json`);
		const facts = expandFacts(scenario);
		// The table's overrides; the engine fills in the defaults and refuses an unknown name.
		const rules = scenario.rules ?? {};
		for (const check of scenario.checks) {
			const { state: view } = engine.fold({ facts, today: check.today, rules, keepClosed: 0 });
			expect(
				v.safeParse(GoalStateViewSchema, view).issues,
				`${check.today} view shape`,
			).toBeUndefined();
			expect(mismatches(check.expect, view), `today ${check.today}`).toEqual([]);
		}
	});
}
