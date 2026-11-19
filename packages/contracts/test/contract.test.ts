import { describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import * as v from 'valibot';
import * as contracts from '@tsundoku/contracts';

const samples = new URL('../samples/', import.meta.url);

const views = Object.entries(contracts).filter(([name]) => name.endsWith('View'));

describe('every *View export has a sample in samples/ that parses', () => {
	for (const [name, view] of views) {
		test(name, async () => {
			const sample: unknown = await Bun.file(new URL(`${name}.json`, samples)).json();
			const output = v.parse(view as v.GenericSchema, sample);
			// The wire is JSON text, so the round trip must still parse.
			const wire: unknown = JSON.parse(JSON.stringify(output));
			expect(v.safeParse(view as v.GenericSchema, wire).issues).toBeUndefined();
		});
	}

	test('no sample is orphaned', () => {
		const names = new Set(views.map(([name]) => `${name}.json`));
		expect(readdirSync(samples).filter((file) => !names.has(file))).toEqual([]);
	});
});
