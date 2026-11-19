import { describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import * as v from 'valibot';
import { SyncScenario } from '@tsundoku/contracts';

const dir = new URL('../sync-scenarios/', import.meta.url);
const files = readdirSync(dir)
	.filter((file) => file.endsWith('.json'))
	.sort();

const load = async (file: string): Promise<unknown> => await Bun.file(new URL(file, dir)).json();

describe('sync scenarios', () => {
	test('every fixture parses as SyncScenario', async () => {
		expect(files.length).toBeGreaterThan(0);
		for (const file of files) {
			expect(v.safeParse(SyncScenario, await load(file)).issues, file).toBeUndefined();
		}
	});

	test('fixture names are unique and sorted with a 3-digit prefix', () => {
		for (const file of files) expect(file).toMatch(/^\d{3}-[a-z0-9-]+\.json$/);
		const prefixes = files.map((file) => file.slice(0, 3));
		expect(new Set(prefixes).size).toBe(prefixes.length);
		expect(files).toEqual([...files].sort());
	});

	test('noop and health-only end with expect == given', async () => {
		for (const file of ['000-noop.json', '001-health-only.json']) {
			const scenario = v.parse(SyncScenario, await load(file));
			expect(scenario.expect, file).toEqual(scenario.given);
		}
	});
});
