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

	test('fixture names match their file and are unique', async () => {
		for (const file of files) expect(file).toMatch(/^\d{3}-[a-z0-9-]+\.json$/);
		const names: string[] = [];
		for (const file of files) {
			const scenario = v.parse(SyncScenario, await load(file));
			expect(scenario.name, file).toBe(file.replace(/\.json$/, ''));
			names.push(scenario.name);
		}
		expect(new Set(names).size).toBe(names.length);
	});

	test('a fixture with an unknown key fails SyncScenario', async () => {
		const fixture = (await load('001-health-only.json')) as Record<string, unknown>;
		expect(v.safeParse(SyncScenario, { ...fixture, extra: 1 }).success).toBe(false);
	});

	test('a server step missing body fails SyncScenario', async () => {
		const fixture = (await load('001-health-only.json')) as {
			steps: { response: Record<string, unknown> }[];
		};
		const { body: _body, ...response } = fixture.steps[0]!.response;
		const broken = { ...fixture, steps: [{ ...fixture.steps[0], response }] };
		expect(v.safeParse(SyncScenario, broken).success).toBe(false);
	});

	test('noop and health-only end with expect == given', async () => {
		for (const file of ['000-noop.json', '001-health-only.json']) {
			const scenario = v.parse(SyncScenario, await load(file));
			expect(scenario.expect, file).toEqual(scenario.given);
		}
	});

	test('a placeholder instant is accepted in receivedAt and createdAt only, and a typo in a row fails', async () => {
		const fixture = (await load('007-offline-queue.json')) as {
			expect: { local: { facts: Record<string, unknown>[]; goals: Record<string, unknown>[] } };
		};
		const edit = (change: (local: typeof fixture.expect.local) => void) => {
			const copy = structuredClone(fixture);
			change(copy.expect.local);
			return v.safeParse(SyncScenario, copy).success;
		};
		expect(edit(() => {})).toBe(true);
		expect(edit((l) => (l.facts[0]!['occurredAt'] = '<instant>'))).toBe(false);
		expect(edit((l) => (l.goals[0]!['createdAt'] = 'soon'))).toBe(false);
		expect(edit((l) => (l.facts[0]!['recievedAt'] = 'x'))).toBe(false);
	});
});
